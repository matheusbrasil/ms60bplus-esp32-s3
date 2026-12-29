#include "web_server.h"

#include <Arduino.h>
#include <cJSON.h>
#include <esp_heap_caps.h>
#include <esp_http_server.h>
#include <esp_https_server.h>
#include <esp_random.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <lwip/sockets.h>
#include <mbedtls/platform.h>

#include <atomic>

#include "config.h"
#include "midi_codec.h"
#include "pedal_guard.h"
#include "tls_cert.h"
#include "web_assets.h"
#include "wifi_link.h"

// s_clients, s_editor and s_tunerOn are only touched from the HTTP server task (request handlers, the close hook and
// httpd_queue_work callbacks all run there). Other tasks hand messages over through s_queue.
namespace web {
namespace {

constexpr int MAX_CLIENTS = 6;
enum Kind : uint8_t { FROM_PEDAL = 1, FROM_PAGE = 2, STATUS = 3 };
struct Item { Kind kind; uint16_t len; uint8_t data[]; };  // for FROM_PEDAL, data starts with the kind byte

httpd_handle_t s_server, s_setup;
QueueHandle_t s_queue;
std::atomic<bool> s_drainQueued{false};
int s_clients[MAX_CLIENTS];
int s_clientCount = 0;
bool s_editor = false, s_tunerOn = false;
char s_hello[6 + 32 + 1];   // "hello <token>", new at every start

const uint8_t EDITOR_ON[] = {0xF0, 0x52, 0x00, 0x6E, 0x50, 0xF7};
const uint8_t EDITOR_OFF[] = {0xF0, 0x52, 0x00, 0x6E, 0x51, 0xF7};
const uint8_t TUNER_OFF[] = {0xF0, 0x52, 0x00, 0x6E, 0x64, 0x0C, 0xF7};

bool isClient(int fd) {
  for (int i = 0; i < s_clientCount; i++) if (s_clients[i] == fd) return true;
  return false;
}
void dropClient(int fd) {
  for (int i = 0; i < s_clientCount; i++) if (s_clients[i] == fd) { s_clients[i] = s_clients[--s_clientCount]; return; }
}

bool sendTo(int fd, httpd_ws_type_t type, const uint8_t* data, size_t len) {
  httpd_ws_frame_t f = {};
  f.final = true;
  f.type = type;
  f.payload = const_cast<uint8_t*>(data);
  f.len = len;
  return httpd_ws_send_frame_async(s_server, fd, &f) == ESP_OK;
}

void broadcast(httpd_ws_type_t type, const uint8_t* data, size_t len, int except = -1) {
  for (int i = s_clientCount - 1; i >= 0; i--) {
    int fd = s_clients[i];
    if (fd == except || sendTo(fd, type, data, len)) continue;
    Serial.printf("Page on socket %d stopped answering, closed\n", fd);
    dropClient(fd);
    httpd_sess_trigger_close(s_server, fd);
  }
}

String statusJson() {
  usbmidi::Info i = usbmidi::info();
  cJSON* o = cJSON_CreateObject();
  cJSON_AddStringToObject(o, "t", "status");
  cJSON_AddStringToObject(o, "version", REMOTE_VERSION);
  cJSON_AddBoolToObject(o, "pedal", i.connected);
  cJSON_AddStringToObject(o, "product", i.product);
  cJSON_AddNumberToObject(o, "pid", i.pid);
  cJSON_AddStringToObject(o, "error", i.error);
  cJSON_AddNumberToObject(o, "clients", s_clientCount);
  cJSON_AddStringToObject(o, "apIp", wifilink::apIp().c_str());
  cJSON_AddStringToObject(o, "staIp", wifilink::staIp().c_str());
  cJSON_AddStringToObject(o, "staSsid", wifilink::staSsid().c_str());
  char* s = cJSON_PrintUnformatted(o);
  String out = s ? s : "{}";
  cJSON_free(s);
  cJSON_Delete(o);
  return out;
}

void broadcastStatus() {
  String s = statusJson();
  broadcast(HTTPD_WS_TYPE_TEXT, reinterpret_cast<const uint8_t*>(s.c_str()), s.length());
}

// Editor mode makes the pedal report knob turns and patch changes. It is on while a page is open.
void updateEditorMode() {
  bool want = s_clientCount > 0;
  if (!usbmidi::info().connected) { s_editor = s_tunerOn = false; return; }
  if (want == s_editor) return;
  if (!want && s_tunerOn) { usbmidi::send(TUNER_OFF, sizeof TUNER_OFF); s_tunerOn = false; }
  if (usbmidi::send(want ? EDITOR_ON : EDITOR_OFF, sizeof EDITOR_ON)) s_editor = want;
}

void drain(void*) {
  s_drainQueued = false;   // before reading, so that an item added meanwhile queues another run
  Item* it;
  while (xQueueReceive(s_queue, &it, 0) == pdTRUE) {
    if (it->kind == STATUS) { s_editor = s_tunerOn = false; updateEditorMode(); broadcastStatus(); }
    else broadcast(HTTPD_WS_TYPE_BINARY, it->data, it->len);
    free(it);
  }
}

void post(Kind kind, const uint8_t* msg, size_t len) {
  if (!s_server) return;
  auto* it = static_cast<Item*>(malloc(sizeof(Item) + len + 1));
  if (!it) return;
  it->kind = kind;
  it->len = len + 1;
  it->data[0] = kind;
  if (len) memcpy(it->data + 1, msg, len);
  if (xQueueSend(s_queue, &it, 0) != pdTRUE) { free(it); Serial.println("Message to the pages dropped: queue full"); return; }
  if (!s_drainQueued.exchange(true) && httpd_queue_work(s_server, drain, nullptr) != ESP_OK) s_drainQueued = false;
}

String header(httpd_req_t* r, const char* name) {
  size_t n = httpd_req_get_hdr_value_len(r, name);
  if (!n || n > 200) return String();
  char buf[201];
  return httpd_req_get_hdr_value_str(r, name, buf, sizeof buf) == ESP_OK ? String(buf) : String();
}

// A web page from somewhere else, open in the same browser, must not reach the pedal. Browsers send Origin with every
// POST, and do not let such a page read our answers; checking Host as well stops DNS rebinding. The server library
// answers a WebSocket handshake without asking us (IDF 6.1), so sockets prove themselves with a token instead: only a
// page served by this board can read it.
bool trusted(httpd_req_t* r) {
  String host = header(r, "Host"), origin = header(r, "Origin");
  int colon = host.lastIndexOf(':');
  if (!wifilink::isOwnAddress(colon < 0 ? host : host.substring(0, colon))) return false;
  if (!httpd_req_get_hdr_value_len(r, "Origin")) return true;
  return origin.equalsIgnoreCase("https://" + host);
}

void sendTextTo(int fd, const String& s) { sendTo(fd, HTTPD_WS_TYPE_TEXT, reinterpret_cast<const uint8_t*>(s.c_str()), s.length()); }

void toPedal(int fd, const uint8_t* m, size_t n) {
  if (!guard::allows(m, n)) {
    char hex[3 * 16 + 1] = "";
    for (size_t i = 0; i < n && i < 16; i++) sprintf(hex + i * 3, "%02x ", m[i]);
    Serial.printf("Refused: %s(%u bytes)\n", hex, unsigned(n));
    sendTextTo(fd, String("{\"t\":\"blocked\",\"msg\":\"") + hex + "\"}");
    return;
  }
  bool sysex64 = n == 7 && m[4] == 0x64;
  if (sysex64 && m[5] == 0x0B) s_tunerOn = true;
  if (sysex64 && m[5] == 0x0C) s_tunerOn = false;
  if (!usbmidi::send(m, n)) { sendTextTo(fd, "{\"t\":\"busy\"}"); return; }
  if (s_clientCount > 1) {
    static uint8_t echo[midi::MAX_MESSAGE + 1];
    echo[0] = FROM_PAGE;
    memcpy(echo + 1, m, n);
    broadcast(HTTPD_WS_TYPE_BINARY, echo, n + 1, fd);
  }
}

esp_err_t wsHandler(httpd_req_t* r) {
  int fd = httpd_req_to_sockfd(r);
  static uint8_t buf[midi::MAX_MESSAGE];
  httpd_ws_frame_t f = {};
  esp_err_t e = httpd_ws_recv_frame(r, &f, 0);
  if (e != ESP_OK) return e;
  if (f.len > sizeof buf || !f.final) return ESP_FAIL;
  if (f.len) {
    f.payload = buf;
    e = httpd_ws_recv_frame(r, &f, sizeof buf);
    if (e != ESP_OK) return e;
  }
  if (!isClient(fd)) {
    if (f.type != HTTPD_WS_TYPE_TEXT || f.len != strlen(s_hello) || memcmp(buf, s_hello, f.len) || s_clientCount >= MAX_CLIENTS)
      return ESP_FAIL;   // closes the socket
    s_clients[s_clientCount++] = fd;
    int fast = 0;
    socklen_t size = sizeof fast;
    getsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &fast, &size);
    Serial.printf("Page opened, %d now; no-delay %s; free memory %u KB internal, %u KB PSRAM\n", s_clientCount, fast ? "on" : "off",
                  unsigned(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024), unsigned(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / 1024));
    updateEditorMode();
    broadcastStatus();
    return ESP_OK;
  }
  if (f.type == HTTPD_WS_TYPE_BINARY && f.len) toPedal(fd, buf, f.len);
  else if (f.type == HTTPD_WS_TYPE_TEXT && f.len == 4 && !memcmp(buf, "ping", 4)) sendTextTo(fd, "{\"t\":\"pong\"}");
  return ESP_OK;
}

// The server library sends a WebSocket message as two pieces. Without this the second waits for the phone's receipt of the
// first, which phones hold back for up to about 40 ms.
esp_err_t onOpen(httpd_handle_t, int fd) {
  int on = TCP_NO_DELAY;
  if (setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on) != 0) Serial.println("TCP_NODELAY was not accepted");
  return ESP_OK;
}

void leaveWork(void*) { updateEditorMode(); broadcastStatus(); }

void onClose(httpd_handle_t, int fd) {
  int before = s_clientCount;
  dropClient(fd);
  close(fd);
  if (s_clientCount != before) httpd_queue_work(s_server, leaveWork, nullptr);
}

esp_err_t tokenHandler(httpd_req_t* r) {
  if (!trusted(r)) return httpd_resp_send_err(r, HTTPD_403_FORBIDDEN, "Open the page from the board's own address");
  httpd_resp_set_type(r, "text/plain");
  httpd_resp_set_hdr(r, "Cache-Control", "no-store");
  return httpd_resp_sendstr(r, s_hello + 6);
}

esp_err_t sendAsset(httpd_req_t* r, const String& path) {
  for (const auto& a : WEB_ASSETS) {
    if (path != a.path) continue;
    httpd_resp_set_hdr(r, "Cache-Control", "no-cache");   // ask every time; the ETag makes the answer tiny
    httpd_resp_set_hdr(r, "ETag", a.etag);
    httpd_resp_set_hdr(r, "X-Frame-Options", "DENY");
    if (header(r, "If-None-Match") == a.etag) { httpd_resp_set_status(r, "304 Not Modified"); return httpd_resp_send(r, nullptr, 0); }
    httpd_resp_set_type(r, a.type);
    httpd_resp_set_hdr(r, "Content-Encoding", "gzip");
    return httpd_resp_send(r, reinterpret_cast<const char*>(a.data), a.size);
  }
  return httpd_resp_send_err(r, HTTPD_404_NOT_FOUND, "Not found");
}

esp_err_t assetHandler(httpd_req_t* r) {
  String path = r->uri;
  int q = path.indexOf('?');
  if (q >= 0) path = path.substring(0, q);
  return sendAsset(r, path == "/" ? String("/index.html") : path);
}

// Plain HTTP: a device cannot open the real page before it trusts the certificate, so it gets that here.
esp_err_t setupHandler(httpd_req_t* r) {
  if (strncmp(r->uri, "/zoompedal.crt", 14)) return sendAsset(r, "/setup.html");
  httpd_resp_set_type(r, "application/x-x509-ca-cert");
  return httpd_resp_send(r, reinterpret_cast<const char*>(TLS_AUTHORITY), sizeof TLS_AUTHORITY);
}

void* tlsAlloc(size_t n, size_t size) {   // about 40 KB per connection: too much for the internal memory
  void* p = heap_caps_calloc(n, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  return p ? p : calloc(n, size);
}

esp_err_t wifiHandler(httpd_req_t* r) {
  if (!trusted(r)) return httpd_resp_send_err(r, HTTPD_403_FORBIDDEN, "Open the page from the board's own address");
  char body[512];
  if (r->content_len == 0 || r->content_len >= sizeof body) return httpd_resp_send_err(r, HTTPD_400_BAD_REQUEST, "Bad request size");
  size_t got = 0;
  while (got < r->content_len) {
    int n = httpd_req_recv(r, body + got, r->content_len - got);
    if (n <= 0) return ESP_FAIL;
    got += n;
  }
  body[got] = 0;
  cJSON* o = cJSON_Parse(body);
  auto field = [&](const char* k) { const char* v = cJSON_GetStringValue(cJSON_GetObjectItem(o, k)); return String(v ? v : ""); };
  const char* err = o && cJSON_GetStringValue(cJSON_GetObjectItem(o, "ssid"))
                        ? wifilink::save(field("ssid"), field("password"), field("apPassword"))
                        : "Bad request";
  cJSON_Delete(o);
  if (err) return httpd_resp_send_err(r, HTTPD_400_BAD_REQUEST, err);
  httpd_resp_set_type(r, "application/json");
  return httpd_resp_sendstr(r, "{\"ok\":true}");
}

}  // namespace

bool begin() {
  s_queue = xQueueCreate(128, sizeof(Item*));
  mbedtls_platform_set_calloc_free(tlsAlloc, free);
  httpd_ssl_config_t tls = HTTPD_SSL_CONFIG_DEFAULT();
  tls.servercert = reinterpret_cast<const uint8_t*>(TLS_CERT);
  tls.servercert_len = sizeof TLS_CERT;
  tls.prvtkey_pem = reinterpret_cast<const uint8_t*>(TLS_KEY);
  tls.prvtkey_len = sizeof TLS_KEY;
  tls.tls_handshake_timeout_ms = 4000;
  httpd_config_t& c = tls.httpd;
  c.stack_size = 12288;
  c.core_id = 0;
  c.max_open_sockets = 7;
  c.lru_purge_enable = true;
  c.send_wait_timeout = 2;
  c.recv_wait_timeout = 5;
  c.keep_alive_enable = true;   // notices a phone that walked away
  c.keep_alive_idle = 5;
  c.keep_alive_interval = 3;
  c.keep_alive_count = 3;
  c.uri_match_fn = httpd_uri_match_wildcard;
  c.open_fn = onOpen;
  c.close_fn = onClose;
  if (!s_queue || httpd_ssl_start(&s_server, &tls) != ESP_OK) { Serial.println("The web server did not start"); return false; }

  strcpy(s_hello, "hello ");
  for (int i = 0; i < 4; i++) sprintf(s_hello + 6 + i * 8, "%08lx", static_cast<unsigned long>(esp_random()));

  httpd_uri_t ws = {};
  ws.uri = "/ws";
  ws.method = HTTP_GET;
  ws.handler = wsHandler;
  ws.is_websocket = true;
  httpd_uri_t wifi = {};
  wifi.uri = "/api/wifi";
  wifi.method = HTTP_POST;
  wifi.handler = wifiHandler;
  httpd_uri_t token = {};
  token.uri = "/api/token";
  token.method = HTTP_GET;
  token.handler = tokenHandler;
  httpd_uri_t files = {};
  files.uri = "/*";
  files.method = HTTP_GET;
  files.handler = assetHandler;
  httpd_config_t plain = HTTPD_DEFAULT_CONFIG();   // its ctrl_port differs from the TLS server's
  plain.core_id = 0;
  plain.max_open_sockets = 2;
  plain.lru_purge_enable = true;
  plain.uri_match_fn = httpd_uri_match_wildcard;
  httpd_uri_t setup = files;
  setup.handler = setupHandler;
  if (httpd_start(&s_setup, &plain) != ESP_OK || httpd_register_uri_handler(s_setup, &setup) != ESP_OK)
    Serial.println("The set-up page on port 80 did not start");

  return httpd_register_uri_handler(s_server, &ws) == ESP_OK && httpd_register_uri_handler(s_server, &wifi) == ESP_OK &&
         httpd_register_uri_handler(s_server, &token) == ESP_OK &&
         httpd_register_uri_handler(s_server, &files) == ESP_OK;
}

void fromPedal(const uint8_t* msg, size_t len) { post(FROM_PEDAL, msg, len); }
void pedalState(const usbmidi::Info&) { post(STATUS, nullptr, 0); }

}  // namespace web
