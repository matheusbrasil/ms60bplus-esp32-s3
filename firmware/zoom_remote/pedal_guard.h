// Allowlist of the messages the remote may send to the MS-60B+. Everything else is refused before it reaches USB.
//
// The pedal's SysEx set also contains commands that arm a firmware update (01), write any value into live DSP
// memory (2F), stop the audio engine (2D/56) and write, delete or format its file system (60 ..). None of those is
// needed to play, and a bug in a page must not be able to reach them, so they are not on this list.
#pragma once
#include <cstddef>
#include <cstdint>

namespace guard {

constexpr size_t PATCH_PACKED = 970;                       // 848 bytes, 7-bit packed
constexpr size_t LEN_EDIT_BUFFER = 5 + PATCH_PACKED + 1;   // F0 52 00 6E 28 <patch> F7
constexpr size_t LEN_STORE = 5 + 8 + PATCH_PACKED + 5 + 1; // F0 52 00 6E 45 <h t o len, 2x7 each> <patch> <crc> F7

inline uint32_t value5x7(const uint8_t* p) {
  return p[0] | uint32_t(p[1]) << 7 | uint32_t(p[2]) << 14 | uint32_t(p[3]) << 21 | uint32_t(p[4]) << 28;
}

// 64 20 00 <slot> <param> <value 5x7>
inline bool parameterAllowed(uint8_t slot, uint8_t param, uint32_t value) {
  if (slot < 6) return param <= 13;                        // 0 on/off, 1 effect id, 2..13 knobs
  if (slot != 0x64) return false;
  switch (param) {                                         // the pedal's system target
    case 0x01: return value < 6;                           // selected slot
    case 0x02: return value >= 40 && value <= 250;         // tempo (the pedal itself does not check the range)
    case 0x0F: return value <= 1;                          // AUTO SAVE
  }
  return false;                                            // includes 09 (move), which can hang the pedal
}

inline bool allows(const uint8_t* m, size_t n) {
  if (n < 2) return false;
  if (m[0] < 0xF0) {
    for (size_t i = 1; i < n; i++) if (m[i] & 0x80) return false;
    if ((m[0] & 0xF0) == 0xC0) return n == 2;                                       // Program Change
    if ((m[0] & 0xF0) == 0xB0) return n == 3 && (m[1] == 0 || m[1] == 32);          // Bank Select
    return false;
  }
  if (m[0] != 0xF0 || m[n - 1] != 0xF7) return false;
  for (size_t i = 1; i + 1 < n; i++) if (m[i] & 0x80) return false;                 // exactly one message
  if (n == 6 && m[1] == 0x7E && m[3] == 0x06 && m[4] == 0x01) return true;          // identity request
  if (n < 6 || m[1] != 0x52 || m[3] != 0x6E) return false;
  switch (m[4]) {
    case 0x05: case 0x33: case 0x44: case 0x50: case 0x51: return n == 6;
    case 0x46: return n == 12;                                                      // read a stored patch
    case 0x28: return n == LEN_EDIT_BUFFER;                                         // load the edit buffer
    case 0x45: return n == LEN_STORE;                                               // store a patch
    case 0x64: break;
    default: return false;
  }
  if (n < 7) return false;
  switch (m[5]) {
    case 0x0A: case 0x0B: case 0x0C: case 0x13: case 0x14: case 0x30: return n == 7; // reads, tuner on/off
    // Erase one patch, the same routine as the pedal's MENU > ERASE PATCH: number as hundreds, tens, units, 2x7 bits each.
    // Never add its neighbour 1E: that erases ten patches at once.
    case 0x1F: return n == 13 && !m[6] && !m[7] && m[8] < 10 && !m[9] && m[10] < 10 && !m[11];
    case 0x20: return n == 15 && m[6] == 0 && parameterAllowed(m[7], m[8], value5x7(m + 9));
  }
  return false;
}

}  // namespace guard
