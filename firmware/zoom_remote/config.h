#pragma once
#define REMOTE_VERSION "1.6.2"
#define HOSTNAME "zoompedal"               // http://zoompedal.local
#define AP_SSID "ZoomPedal"                // the board's own Wi-Fi network, always on
#define AP_DEFAULT_PASSWORD "bassplayer60" // change it on the page (Wi-Fi tab) or here; at least 8 characters
#ifndef TCP_NO_DELAY
#define TCP_NO_DELAY 1                     // 0 only to compare: small messages then wait for the phone's receipt
#endif
#define RESET_BUTTON 0                     // BOOT button: hold 5 s to forget all Wi-Fi settings
