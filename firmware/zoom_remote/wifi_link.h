// The board's own access point plus, optionally, the user's network.
#pragma once
#include <Arduino.h>

namespace wifilink {
void begin();
void loop();
bool isOwnAddress(const String& host);   // host without port: one of our IPs or <HOSTNAME>.local
String apIp();
String staIp();                          // empty while not joined
String staSsid();
// Empty staSsid forgets the network; an empty apPassword keeps the current one. Restarts the board shortly after.
const char* save(const String& staSsid, const String& staPassword, const String& apPassword);  // nullptr = saved
}  // namespace wifilink
