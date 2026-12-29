// clang++ -std=c++17 test/host_test.cpp -o host_test && host_test test/sent_messages.txt
// Packet codec round trips, and the guard: everything the page really sent passes, dangerous commands do not.
#include <cstdio>
#include <fstream>
#include <string>
#include <vector>
#include "../firmware/zoom_remote/midi_codec.h"
#include "../firmware/zoom_remote/pedal_guard.h"
using Bytes = std::vector<uint8_t>;
static int failures = 0;
#define CHECK(x) do { if (!(x)) { failures++; printf("FAILED line %d: %s\n", __LINE__, #x); } } while (0)
static std::vector<Bytes> got;
static void take(void*, const uint8_t* m, size_t n) { got.emplace_back(m, m + n); }
static midi::Decoder dec(take, nullptr);
static Bytes hex(const std::string& s) { Bytes b; for (size_t i = 0; i + 1 < s.size(); ) { if (s[i] == ' ') { i++; continue; } b.push_back(uint8_t(std::stoi(s.substr(i, 2), nullptr, 16))); i += 2; } return b; }
static bool allowed(const std::string& s) { Bytes b = hex(s); return guard::allows(b.data(), b.size()); }

int main(int argc, char** argv) {
  std::vector<Bytes> msgs = {{0xB0, 0, 1}, {0xC0, 5}, {0xF8}, {0xF0, 0xF7}};
  for (int n = 1; n < 1100; n++) { Bytes b{0xF0}; for (int i = 0; i < n; i++) b.push_back(i * 7 & 0x7F); b.push_back(0xF7); msgs.push_back(b); }
  for (size_t cap : {4, 64, 512}) {
    got.clear();
    for (auto& m : msgs) { midi::Encoder e; e.begin(m.data(), m.size()); uint8_t buf[512]; while (!e.done()) { size_t w = e.fill(buf, cap); CHECK(w && w % 4 == 0); for (size_t i = 0; i < w; i += 4) dec.feed(buf + i); } }
    CHECK(got == msgs);
  }
  got.clear();  // joined mid-message, then a clock byte inside a SysEx, then an oversized one
  uint8_t a[][4] = {{4, 1, 2, 3}, {5, 0xF7, 0, 0}, {4, 0xF0, 1, 2}, {0xF, 0xF8, 0, 0}, {6, 3, 0xF7, 0}};
  for (auto& p : a) dec.feed(p);
  CHECK((got == std::vector<Bytes>{{0xF8}, {0xF0, 1, 2, 3, 0xF7}}));
  got.clear();
  uint8_t s0[4] = {4, 0xF0, 1, 1}, s1[4] = {4, 1, 1, 1}, e0[4] = {5, 0xF7, 0, 0};
  dec.feed(s0); for (int i = 0; i < 2000; i++) dec.feed(s1); dec.feed(e0);
  CHECK(got.empty());
  dec.feed(s0); dec.feed(e0);
  CHECK(got.size() == 1);

  for (const char* s : {"F0 52 00 6E 01 F7", "F0 52 00 6E 2D F7", "F0 52 00 6E 2F 00 00 F7", "F0 52 00 6E 5A F7", "F0 52 00 6E 60 10 F7", "F0 52 00 6E 60 24 00 F7",
      "F0 52 00 6E 64 27 F7", "F0 52 00 6E 64 32 F7", "F0 52 00 6E 28 00 F7", "F0 52 00 6E 45 00 F7", "F0 52 00 6E 64 20 00 64 09 00 00 00 00 00 F7",
      "F0 52 00 6E 64 20 00 64 02 05 00 00 00 00 F7", "F0 52 00 6E 64 20 00 06 02 05 00 00 00 00 F7", "F0 52 00 6E 05 F7 F0 52 00 6E 01 F7", "F0 41 10 42 12 F7",
      "F0 52 00 6E 64 1E 00 00 03 00 00 00 F7", "F0 52 00 6E 64 1E F7", "F0 52 00 6E 64 1F F7", "F0 52 00 6E 64 1F 01 00 00 00 00 00 F7",
      "F0 52 00 6E 64 1F 00 00 0A 00 00 00 F7", "F0 52 00 6E 64 1F 00 00 03 01 00 00 F7", "F0 52 00 6E 64 1F 00 00 03 00 0A 00 F7", "90 40 7F", "B0 07 7F", "C0 80", "F0 52 00 6E 05", "F0", "F8", "F0 7E 00 06 02 F7"}) CHECK(!allowed(s));
  for (const char* s : {"F0 7E 7F 06 01 F7", "F0 52 00 6E 50 F7", "F0 52 00 6E 51 F7", "F0 52 00 6E 64 0C F7", "F0 52 00 6E 64 1F 00 00 09 00 09 00 F7", "B0 20 03", "C0 09"}) CHECK(allowed(s));

  int lines = 0;
  if (argc > 1) { std::ifstream f(argv[1]); std::string l; while (std::getline(f, l)) if (!l.empty()) { lines++; if (!allowed(l)) { failures++; printf("REFUSED page message %.40s\n", l.c_str()); } } CHECK(lines > 20); }
  printf("%s: %d page messages checked, %d failures\n", failures ? "FAIL" : "PASS", lines, failures);
  return failures != 0;
}
