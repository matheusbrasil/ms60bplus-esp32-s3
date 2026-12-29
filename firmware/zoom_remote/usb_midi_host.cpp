#include "usb_midi_host.h"

#include <Arduino.h>
#include <esp_heap_caps.h>
#include <esp_log.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <soc/rtc_cntl_struct.h>
#include <soc/usb_dwc_struct.h>
#include <soc/usb_wrap_struct.h>
#include <usb/usb_host.h>

#include "midi_codec.h"

// Everything that touches the device runs in one task (clientTask): the USB callbacks are called from
// usb_host_client_handle_events() in that same task, so the state below needs no locks. Only `s_info` is shared.
namespace usbmidi {
namespace {

constexpr int IN_TRANSFERS = 4;
constexpr size_t OUT_BYTES = 512;
constexpr int TX_QUEUE = 48;

struct Msg { uint16_t len; uint8_t data[]; };

Handlers s_handlers;
QueueHandle_t s_txQueue;
usb_host_client_handle_t s_client;
portMUX_TYPE s_infoLock = portMUX_INITIALIZER_UNLOCKED;
Info s_info;

usb_device_handle_t s_dev = nullptr;
int s_iface = -1;
uint8_t s_epIn = 0, s_epOut = 0;
uint16_t s_mpsIn = 0;
usb_transfer_t* s_in[IN_TRANSFERS] = {};
usb_transfer_t* s_out = nullptr;
int s_inFlight = 0;          // transfers owned by the host stack
bool s_outBusy = false;
bool s_closing = false;
uint8_t s_new[16];           // addresses reported by the event callback, opened one by one in the task loop:
int s_newCount = 0;          // a hub can bring several devices at once
uint8_t s_addr = 0;          // the open device
bool s_reopen = false;       // closing after an error, not because it was unplugged: open it again
uint32_t s_reopenAt = 0;
Msg* s_txMsg = nullptr;
midi::Encoder s_encoder;

void onMessage(void*, const uint8_t* m, size_t n) { s_handlers.message(m, n); }
midi::Decoder s_decoder(onMessage, nullptr);

void publish(const Info& i) {
  portENTER_CRITICAL(&s_infoLock);
  s_info = i;
  portEXIT_CRITICAL(&s_infoLock);
  s_handlers.state(i);
}

void inDone(usb_transfer_t* t) {
  s_inFlight--;
  if (t->status == USB_TRANSFER_STATUS_COMPLETED && !s_closing) {
    for (int i = 0; i + 4 <= t->actual_num_bytes; i += 4) s_decoder.feed(t->data_buffer + i);
    if (usb_host_transfer_submit(t) == ESP_OK) { s_inFlight++; return; }
  }
  if (!s_closing) {   // stall, error or a failed resubmit: start over with the device
    log_w("USB IN transfer ended, status %d", t->status);
    s_closing = s_reopen = true;
  }
}

void pumpTx();
void outDone(usb_transfer_t* t) {
  s_inFlight--;
  s_outBusy = false;
  if (t->status != USB_TRANSFER_STATUS_COMPLETED && !s_closing) {
    log_w("USB OUT transfer ended, status %d", t->status);
    s_closing = s_reopen = true;
  }
  pumpTx();
}

void pumpTx() {
  if (!s_dev || s_closing || s_outBusy || !s_out) return;
  size_t n = 0;
  while (n + 4 <= OUT_BYTES) {   // pack short messages together: a transfer takes at least one USB frame
    if (!s_txMsg) {
      if (xQueueReceive(s_txQueue, &s_txMsg, 0) != pdTRUE) { s_txMsg = nullptr; break; }
      s_encoder.begin(s_txMsg->data, s_txMsg->len);
    }
    n += s_encoder.fill(s_out->data_buffer + n, OUT_BYTES - n);
    if (s_encoder.done()) { free(s_txMsg); s_txMsg = nullptr; }
  }
  if (!n) return;
  s_out->num_bytes = n;
  if (usb_host_transfer_submit(s_out) == ESP_OK) { s_outBusy = true; s_inFlight++; }
  else s_closing = s_reopen = true;
}

void dropTxQueue() {
  free(s_txMsg);
  s_txMsg = nullptr;
  Msg* m;
  while (xQueueReceive(s_txQueue, &m, 0) == pdTRUE) free(m);
}

// The MIDIStreaming interface (audio class, subclass 3) that has an endpoint in each direction. The community
// firmware also exposes audio interfaces; those are left alone.
bool findMidi(const usb_config_desc_t* cfg) {
  int off = 0, iface = -1;
  uint8_t in = 0, out = 0;
  uint16_t mps = 0;
  auto* d = reinterpret_cast<const usb_standard_desc_t*>(cfg);
  while ((d = usb_parse_next_descriptor(d, cfg->wTotalLength, &off)) != nullptr) {
    if (d->bDescriptorType == USB_B_DESCRIPTOR_TYPE_INTERFACE) {
      auto* i = reinterpret_cast<const usb_intf_desc_t*>(d);
      bool midi = i->bInterfaceClass == USB_CLASS_AUDIO && i->bInterfaceSubClass == 3 && i->bAlternateSetting == 0;
      iface = midi ? i->bInterfaceNumber : -1;
      in = out = 0;
    } else if (iface >= 0 && d->bDescriptorType == USB_B_DESCRIPTOR_TYPE_ENDPOINT) {
      auto* e = reinterpret_cast<const usb_ep_desc_t*>(d);
      if (e->bEndpointAddress & 0x80) { in = e->bEndpointAddress; mps = e->wMaxPacketSize & 0x7FF; }
      else out = e->bEndpointAddress;
      if (in && out) { s_iface = iface; s_epIn = in; s_epOut = out; s_mpsIn = mps; return true; }
    }
  }
  return false;
}

void copyString(const usb_str_desc_t* s, char* out, size_t cap) {
  size_t n = 0;
  if (s) for (int i = 0; i < (s->bLength - 2) / 2 && n + 1 < cap; i++) {
    uint16_t c = s->wData[i];
    out[n++] = (c >= 32 && c < 127) ? char(c) : '?';
  }
  out[n] = 0;
}

void releaseDevice() {
  for (auto& t : s_in) if (t) { usb_host_transfer_free(t); t = nullptr; }
  if (s_out) { usb_host_transfer_free(s_out); s_out = nullptr; }
  if (s_iface >= 0) usb_host_interface_release(s_client, s_dev, s_iface);
  s_iface = -1;
  if (s_dev) usb_host_device_close(s_client, s_dev);
  s_dev = nullptr;
  s_inFlight = 0;
  s_outBusy = s_closing = false;
  s_decoder.reset();
  dropTxQueue();
}

void openDevice(uint8_t addr, bool again) {
  Info info;
  auto fail = [&](const char* why, esp_err_t e = ESP_OK) {
    if (e == ESP_OK) snprintf(info.error, sizeof info.error, "%s", why);
    else snprintf(info.error, sizeof info.error, "%s (%s)", why, esp_err_to_name(e));
    log_e("USB: %s", info.error);
    releaseDevice();
    publish(info);
  };
  esp_err_t e = usb_host_device_open(s_client, addr, &s_dev);
  if (e != ESP_OK) {
    s_dev = nullptr;
    if (again) return publish(info);   // it was unplugged in the meantime
    return fail("Could not open the USB device", e);
  }
  s_addr = addr;

  const usb_device_desc_t* dd = nullptr;
  usb_device_info_t di = {};
  const usb_config_desc_t* cfg = nullptr;
  if (usb_host_get_device_descriptor(s_dev, &dd) != ESP_OK || usb_host_device_info(s_dev, &di) != ESP_OK ||
      usb_host_get_active_config_descriptor(s_dev, &cfg) != ESP_OK || !cfg)
    return fail("Could not read the USB descriptors");
  info.vid = dd->idVendor;
  info.pid = dd->idProduct;
  copyString(di.str_desc_product, info.product, sizeof info.product);
  log_i("USB device %04x:%04x \"%s\", configuration %u bytes", info.vid, info.pid, info.product, cfg->wTotalLength);

  if (info.vid != 0x1686) return fail("This USB device is not a ZOOM pedal");
  if (!findMidi(cfg)) return fail("The USB device has no MIDI interface");
  e = usb_host_interface_claim(s_client, s_dev, s_iface, 0);
  if (e != ESP_OK) { s_iface = -1; return fail("Could not claim the MIDI interface", e); }

  if (usb_host_transfer_alloc(OUT_BYTES, 0, &s_out) != ESP_OK) return fail("Out of memory for USB");
  s_out->device_handle = s_dev;
  s_out->bEndpointAddress = s_epOut;
  s_out->callback = outDone;
  s_out->timeout_ms = 0;
  // One packet per transfer: a reply that ends on a full packet then still completes at once.
  for (auto& t : s_in) {
    if (usb_host_transfer_alloc(s_mpsIn, 0, &t) != ESP_OK) return fail("Out of memory for USB");
    t->device_handle = s_dev;
    t->bEndpointAddress = s_epIn;
    t->callback = inDone;
    t->num_bytes = s_mpsIn;
    t->timeout_ms = 0;
  }
  for (auto& t : s_in) {
    e = usb_host_transfer_submit(t);
    if (e != ESP_OK) { log_e("USB IN submit: %s", esp_err_to_name(e)); s_closing = s_reopen = true; break; }
    s_inFlight++;
  }
  dropTxQueue();
  info.connected = !s_closing;
  if (info.connected) publish(info);
}

// Runs until every transfer has come back, then frees the device.
void closeStep() {
  if (s_inFlight > 0) {
    for (uint8_t ep : {s_epIn, s_epOut}) {
      usb_host_endpoint_halt(s_dev, ep);
      usb_host_endpoint_flush(s_dev, ep);
    }
    return;
  }
  releaseDevice();
  if (s_reopen) s_reopenAt = millis() + 1000;
  s_reopen = false;
  publish(Info{});
}

void clientEvent(const usb_host_client_event_msg_t* ev, void*) {
  if (ev->event == USB_HOST_CLIENT_EVENT_NEW_DEV) {
    if (s_newCount < int(sizeof s_new)) s_new[s_newCount++] = ev->new_dev.address;
  }
  else if (ev->event == USB_HOST_CLIENT_EVENT_DEV_GONE && ev->dev_gone.dev_hdl == s_dev) { s_closing = true; s_reopen = false; }
}

void clientTask(void*) {
  for (;;) {
    // send() unblocks this wait; the timeout only paces closeStep()
    usb_host_client_handle_events(s_client, s_closing ? pdMS_TO_TICKS(10) : pdMS_TO_TICKS(500));
    if (s_dev && s_closing) { closeStep(); continue; }
    while (s_newCount && !s_dev) {
      uint8_t a = s_new[0];
      memmove(s_new, s_new + 1, --s_newCount);
      s_reopenAt = 0;
      openDevice(a, false);
    }
    if (s_dev && !s_closing) s_newCount = 0;   // the pedal is open: whatever else is on the hub does not matter
    if (s_reopenAt && !s_dev && int32_t(millis() - s_reopenAt) >= 0) { s_reopenAt = 0; openDevice(s_addr, true); }
    pumpTx();
  }
}

// The USB library names the step that failed only in its own log, which otherwise does not reach the COM port.
int libraryLog(const char* format, va_list args) {
  char line[200];
  int n = vsnprintf(line, sizeof line, format, args);
  Serial.print(line);
  return n;
}

// Called halfway through the start of a device, once it has said who it is. Accepts everything; only for the log.
bool deviceSeen(const usb_device_desc_t* d, uint8_t*) {
  Serial.printf("USB device answered: %04x:%04x, USB %x, class %u, first packet size %u, %u configuration(s)\n", d->idVendor, d->idProduct,
                d->bcdUSB, d->bDeviceClass, d->bMaxPacketSize0, d->bNumConfigurations);
  return true;
}

void daemonTask(void*) {
  for (;;) {
    uint32_t flags = 0;
    usb_host_lib_handle_events(portMAX_DELAY, &flags);
    if (flags & USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS) usb_host_device_free_all();
  }
}

}  // namespace

bool begin(const Handlers& handlers) {
  s_handlers = handlers;
  esp_log_set_vprintf(libraryLog);
  esp_log_level_set("*", ESP_LOG_ERROR);
  esp_log_write(ESP_LOG_ERROR, "USB", "USB library messages are shown here\n");
  s_txQueue = xQueueCreate(TX_QUEUE, sizeof(Msg*));
  usb_host_config_t host = {};
  host.intr_flags = ESP_INTR_FLAG_LEVEL1;
  host.enum_filter_cb = deviceSeen;
  esp_err_t e = usb_host_install(&host);
  if (e != ESP_OK) { log_e("usb_host_install: %s", esp_err_to_name(e)); return false; }
  xTaskCreatePinnedToCore(daemonTask, "usb_daemon", 4096, nullptr, 10, nullptr, 1);

  usb_host_client_config_t client = {};
  client.is_synchronous = false;
  client.max_num_event_msg = 16;
  client.async.client_event_callback = clientEvent;
  e = usb_host_client_register(&client, &s_client);
  if (e != ESP_OK) { log_e("usb_host_client_register: %s", esp_err_to_name(e)); return false; }
  return xTaskCreatePinnedToCore(clientTask, "usb_midi", 6144, nullptr, 9, nullptr, 1) == pdPASS;
}

bool send(const uint8_t* msg, size_t len) {
  if (!len || len > midi::MAX_MESSAGE || !info().connected) return false;
  auto* m = static_cast<Msg*>(malloc(sizeof(Msg) + len));
  if (!m) return false;
  m->len = len;
  memcpy(m->data, msg, len);
  if (xQueueSend(s_txQueue, &m, 0) != pdTRUE) { free(m); return false; }
  usb_host_client_unblock(s_client);
  return true;
}

void logPort() {
  static uint32_t last = UINT32_MAX;
  if (!s_client) return;
  usb_dwc_hprt_reg_t p;
  p.val = USB_DWC.hprt_reg.val;
  usb_host_lib_info_t li = {};
  usb_host_lib_info(&li);
  // Bus traffic flips the data lines all the time: they only say something while nothing is connected.
  uint32_t lines = p.prtconnsts ? 0 : p.prtlnsts;
  uint32_t now = p.prtconnsts | p.prtena << 1 | p.prtpwr << 2 | p.prtspd << 3 | lines << 5 | uint32_t(li.num_devices) << 8;
  if (now == last) return;
  last = now;
  static const char* const SPEED[] = {"high", "full", "low", "?"};
  Serial.printf("USB port: %s, %s, power %s, speed %s, D+ %d D- %d, devices %d, PHY %d%d pad %d\n",
                p.prtconnsts ? "something is connected" : "nothing connected", p.prtena ? "enabled" : "not enabled",
                p.prtpwr ? "on" : "off", p.prtconnsts ? SPEED[p.prtspd] : "-", int(lines & 1), int(lines >> 1), li.num_devices,
                int(RTCCNTL.usb_conf.sw_hw_usb_phy_sel), int(RTCCNTL.usb_conf.sw_usb_phy_sel), int(USB_WRAP.otg_conf.pad_enable));
}

Info info() {
  portENTER_CRITICAL(&s_infoLock);
  Info i = s_info;
  portEXIT_CRITICAL(&s_infoLock);
  return i;
}

}  // namespace usbmidi
