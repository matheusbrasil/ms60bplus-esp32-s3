// Port 443: the page and its WebSocket, over TLS. Port 80: only the set-up page with the certificate to install.
// Bridges WebSocket clients to the pedal.
//
// WebSocket /ws
//   page -> board, binary : one complete MIDI message (checked against pedal_guard.h)
//   board -> page, binary : 0x01 + a MIDI message from the pedal, or 0x02 + a message another page sent to it
//   board -> page, text   : JSON {"t":"status",...}, {"t":"blocked","msg":"<hex>"} or {"t":"busy"}
//   page -> board, text   : first "hello <token>" with the token from GET /api/token, else the socket is closed
//   page -> board, text   : "ping", answered with {"t":"pong"}
#pragma once
#include <cstddef>
#include <cstdint>
#include "usb_midi_host.h"

namespace web {
bool begin();
void fromPedal(const uint8_t* msg, size_t len);  // any task
void pedalState(const usbmidi::Info& info);      // any task
}  // namespace web
