#include "wifi_link.h"

#include <ESPmDNS.h>
#include <Preferences.h>
#include <WiFi.h>

#include "config.h"

namespace wifilink {
namespace {
String s_ssid, s_password, s_apPassword;
uint32_t s_nextTry = 0, s_restartAt = 0, s_buttonSince = 0;
bool s_joined = false;

void restartSoon() { s_restartAt = millis() + 1200; }
}  // namespace

void begin() {
  pinMode(RESET_BUTTON, INPUT_PULLUP);
  Preferences p;
  if (p.begin("wifi", false)) {
    s_ssid = p.getString("ssid", "");
    s_password = p.getString("pass", "");
    s_apPassword = p.getString("ap", "");
    p.end();
  }
  if (s_apPassword.length() < 8) s_apPassword = AP_DEFAULT_PASSWORD;

  WiFi.persistent(false);
  WiFi.setHostname(HOSTNAME);
  WiFi.mode(s_ssid.length() ? WIFI_AP_STA : WIFI_AP);
  WiFi.setSleep(false);               // modem sleep adds up to 100 ms to every knob move
  WiFi.setAutoReconnect(false);       // loop() decides when: a scan interrupts the phones on our own network
  if (!WiFi.softAP(AP_SSID, s_apPassword.c_str())) Serial.println("Wi-Fi: the access point did not start");
  Serial.printf("Wi-Fi: network \"%s\", set up a phone at http://%s\n", AP_SSID, apIp().c_str());
  if (!MDNS.begin(HOSTNAME)) Serial.println("mDNS did not start; use the IP address");
  else MDNS.addService("https", "tcp", 443);
}

void loop() {
  uint32_t now = millis();
  if (s_restartAt && int32_t(now - s_restartAt) >= 0) ESP.restart();

  if (digitalRead(RESET_BUTTON) == LOW) {
    if (!s_buttonSince) s_buttonSince = now | 1;
    else if (!s_restartAt && now - s_buttonSince > 5000) {
      Preferences p;
      if (p.begin("wifi", false)) { p.clear(); p.end(); }
      Serial.println("Wi-Fi settings erased, restarting");
      restartSoon();
    }
  } else s_buttonSince = 0;

  if (!s_ssid.length()) return;
  bool joined = WiFi.status() == WL_CONNECTED;
  if (joined != s_joined) {
    s_joined = joined;
    if (joined) Serial.printf("Wi-Fi: joined \"%s\", page at https://%s.local (%s)\n", s_ssid.c_str(), HOSTNAME, staIp().c_str());
    else Serial.printf("Wi-Fi: lost \"%s\"\n", s_ssid.c_str());
  }
  if (!joined && int32_t(now - s_nextTry) >= 0 && WiFi.softAPgetStationNum() == 0) {
    s_nextTry = now + 20000;
    WiFi.begin(s_ssid.c_str(), s_password.c_str());
  }
}

String apIp() { return WiFi.softAPIP().toString(); }
String staIp() { return WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : String(); }
String staSsid() { return s_ssid; }

bool isOwnAddress(const String& host) {
  if (host.equalsIgnoreCase(HOSTNAME ".local") || host == apIp()) return true;
  String sta = staIp();
  return sta.length() && host == sta;
}

const char* save(const String& staSsid, const String& staPassword, const String& apPassword) {
  if (staSsid.length() > 32) return "The network name is longer than 32 characters";
  if (staPassword.length() && (staPassword.length() < 8 || staPassword.length() > 63)) return "The network password must have 8 to 63 characters";
  if (apPassword.length() && (apPassword.length() < 8 || apPassword.length() > 63)) return "The ZoomPedal password must have 8 to 63 characters";
  Preferences p;
  if (!p.begin("wifi", false)) return "The settings storage could not be opened";
  bool ok = true;
  if (staSsid.length()) {
    ok = p.putString("ssid", staSsid) == staSsid.length();
    if (staPassword.length()) ok = ok && p.putString("pass", staPassword) == staPassword.length();
    else if (staSsid != s_ssid) p.remove("pass");   // same network, empty box = keep the stored password
  } else { p.remove("ssid"); p.remove("pass"); }
  if (apPassword.length()) ok = ok && p.putString("ap", apPassword) == apPassword.length();
  p.end();
  if (!ok) return "The settings could not be stored";
  restartSoon();
  return nullptr;
}

}  // namespace wifilink
