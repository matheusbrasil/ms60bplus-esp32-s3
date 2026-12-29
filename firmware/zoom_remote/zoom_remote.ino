// Wi-Fi remote for the ZOOM MS-60B+ on an ESP32-S3: USB host to the pedal, web page to the phone. See README.md.
#include "config.h"
#include "usb_midi_host.h"
#include "web_server.h"
#include "wifi_link.h"

static void onPedalState(const usbmidi::Info& i) {
  if (i.connected) Serial.printf("Pedal connected: %s (%04x:%04x)\n", i.product, i.vid, i.pid);
  else Serial.printf("No pedal%s%s\n", i.error[0] ? ": " : "", i.error);
  web::pedalState(i);
}

void setup() {
  Serial.begin(115200);   // UART0, the board's COM port: the native USB port belongs to the pedal
  Serial.println("\nZoom remote " REMOTE_VERSION);
  wifilink::begin();
  web::begin();
  if (!usbmidi::begin({web::fromPedal, onPedalState})) Serial.println("The USB host did not start");
}

void loop() {
  wifilink::loop();
  usbmidi::logPort();
  delay(50);
}
