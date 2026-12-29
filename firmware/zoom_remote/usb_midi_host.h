// USB host for one class-compliant MIDI device (the pedal), on the ESP32-S3 OTG port (GPIO19 = D-, GPIO20 = D+).
#pragma once
#include <cstddef>
#include <cstdint>

namespace usbmidi {

struct Info {
  bool connected = false;
  uint16_t vid = 0, pid = 0;
  char product[64] = "";
  char error[96] = "";   // why the last device was not usable, empty when fine
};

struct Handlers {
  void (*message)(const uint8_t* msg, size_t len);  // a complete MIDI message from the device
  void (*state)(const Info& info);                  // connected, disconnected or rejected
};

bool begin(const Handlers& handlers);
// Queues one complete MIDI message (copied). False when nothing is connected or the queue is full.
bool send(const uint8_t* msg, size_t len);
Info info();

// Prints what the USB port senses to the serial log: at the start and whenever it changes. Call it often.
void logPort();

}  // namespace usbmidi
