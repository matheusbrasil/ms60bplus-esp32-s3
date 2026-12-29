// USB-MIDI 1.0 event packets <-> complete MIDI messages. No Arduino or IDF dependency, so test/ runs it on a PC.
#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace midi {

constexpr size_t MAX_MESSAGE = 4096;  // the longest message used here (a patch store) is under 1 KB

// Data bytes of a channel or system-common message, from its status byte. -1 = not a message start we handle.
inline int messageLength(uint8_t status) {
  switch (status & 0xF0) {
    case 0x80: case 0x90: case 0xA0: case 0xB0: case 0xE0: return 3;
    case 0xC0: case 0xD0: return 2;
  }
  switch (status) {
    case 0xF1: case 0xF3: return 2;
    case 0xF2: return 3;
    case 0xF6: case 0xF8: case 0xFA: case 0xFB: case 0xFC: case 0xFE: case 0xFF: return 1;
  }
  return -1;
}

// Splits one complete message into 4-byte event packets, a buffer at a time.
class Encoder {
 public:
  void begin(const uint8_t* msg, size_t len) { m_ = msg; n_ = len; i_ = 0; }
  bool done() const { return i_ >= n_; }
  // Writes whole packets only. Returns the bytes written.
  size_t fill(uint8_t* out, size_t cap) {
    size_t w = 0;
    while (!done() && w + 4 <= cap) {
      uint8_t* p = out + w;
      memset(p, 0, 4);
      if (m_[0] == 0xF0) {
        size_t left = n_ - i_, k = left > 3 ? 3 : left;
        p[0] = left > 3 ? 0x4 : uint8_t(0x4 + left);  // 4 = continues, 5/6/7 = ends with 1/2/3 bytes
        memcpy(p + 1, m_ + i_, k);
        i_ += k;
      } else {
        uint8_t s = m_[0];
        p[0] = s < 0xF0 ? s >> 4 : (n_ == 1 ? (s >= 0xF8 ? 0xF : 0x5) : n_ == 2 ? 0x2 : 0x3);
        memcpy(p + 1, m_, n_ > 3 ? 3 : n_);
        i_ = n_;
      }
      w += 4;
    }
    return w;
  }

 private:
  const uint8_t* m_ = nullptr;
  size_t n_ = 0, i_ = 0;
};

// Rebuilds complete messages from event packets.
class Decoder {
 public:
  using Callback = void (*)(void* ctx, const uint8_t* msg, size_t len);
  Decoder(Callback cb, void* ctx) : cb_(cb), ctx_(ctx) {}
  void reset() { len_ = 0; drop_ = false; }

  void feed(const uint8_t* p) {
    uint8_t cin = p[0] & 0x0F;
    switch (cin) {
      case 0x0: case 0x1: return;                       // padding / reserved
      case 0x4: sysex(p + 1, 3, false); return;
      case 0x5:                                         // SysEx ends with 1 byte, or a 1-byte system common
        if (p[1] == 0xF7) sysex(p + 1, 1, true); else cb_(ctx_, p + 1, 1);
        return;
      case 0x6: sysex(p + 1, 2, true); return;
      case 0x7: sysex(p + 1, 3, true); return;
      case 0x2: case 0xC: case 0xD: cb_(ctx_, p + 1, 2); return;
      case 0xF: cb_(ctx_, p + 1, 1); return;            // real time may arrive inside a SysEx
      default: cb_(ctx_, p + 1, 3); return;
    }
  }

 private:
  void sysex(const uint8_t* d, size_t n, bool end) {
    if (d[0] == 0xF0) { len_ = 0; drop_ = false; }      // a new start always resynchronises
    else if (len_ == 0) drop_ = true;                   // joined in the middle of a message
    if (!drop_ && len_ + n > MAX_MESSAGE) drop_ = true;
    if (!drop_) { memcpy(buf_ + len_, d, n); len_ += n; }
    if (end) {
      if (!drop_) cb_(ctx_, buf_, len_);
      reset();
    }
  }
  Callback cb_;
  void* ctx_;
  uint8_t buf_[MAX_MESSAGE];
  size_t len_ = 0;
  bool drop_ = false;
};

}  // namespace midi
