# Build, flash and set up

Close the `USB-OTG` pad first: see [HARDWARE.md](HARDWARE.md).

## 1. What to install on the computer

- [Node.js](https://nodejs.org) 22 or later
- [arduino-cli](https://arduino.github.io/arduino-cli/latest/installation/), or the Arduino IDE, which contains it
- OpenSSL. Git for Windows brings it; macOS and Linux usually have it
- esptool 5 or later, for flashing: `pip install esptool`

Add the ESP32 core. This project was built with version **4.0.0**, a download of several hundred MB:

```
arduino-cli config init
arduino-cli config add board_manager.additional_urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
arduino-cli core update-index
arduino-cli core install esp32:esp32@4.0.0
```

## 2. Build

On Windows, in this folder:

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

It makes a certificate the first time, packs the app and compiles the firmware into `build/`:

| File | Use |
|---|---|
| `zoom_remote_full.bin` | First installation. Writes the whole flash |
| `zoom_remote_update.bin` | Later versions. Keeps the Wi-Fi settings |

The same steps by hand, for macOS and Linux (not tried there yet):

```
node tools/make_cert.mjs
node tools/build_web.mjs
arduino-cli compile --output-dir build -b esp32:esp32:esp32s3:FlashSize=16M,PSRAM=opi,PartitionScheme=app3M_fat9M_16MB,CDCOnBoot=default,DebugLevel=info firmware/zoom_remote
```

The results are then called `build/zoom_remote.ino.merged.bin` (full) and `build/zoom_remote.ino.bin` (update).

### The certificate

Phones only let a page run as a full-screen app over HTTPS, so the board needs a certificate. `tools/make_cert.mjs` makes
one that is valid for 800 days and only for `192.168.4.1` and `zoompedal.local`. The key that signed it is deleted at once,
so nothing else can ever be signed with it.

**`firmware/zoom_remote/tls_cert.h` and everything in `build/` contain your board's private key. Do not publish or share
them.** Git ignores them here.

`node tools/make_cert.mjs --replace` makes a new one. Then build, flash, and install the new certificate on every device.

## 3. Flash

Connect the board to the computer by its **`COM`** port, with nothing on `USB`. Find the port number in Device Manager and use
it instead of `COM5`.

First installation. **This erases everything on the board:**

```powershell
esptool --chip esp32s3 --port COM5 --baud 921600 write-flash 0x0 build/zoom_remote_full.bin
```

Later updates:

```powershell
esptool --chip esp32s3 --port COM5 --baud 921600 write-flash 0x10000 build/zoom_remote_update.bin
```

If it does not connect, hold `BOOT`, tap `RST`, release `BOOT` and run it again.

## 4. Set up a phone, tablet or computer

<img src="images/setup.png" alt="The set-up page" width="300">

1. Join the Wi-Fi network **`ZoomPedal`**, password **`bassplayer60`**. If the phone says there is no internet, stay
   connected.
2. Open **`http://192.168.4.1`**. This page has the board's certificate and the steps for your device. Install it once per
   device.
3. Open **`https://192.168.4.1`** and add it to the Home Screen. From then on it opens from its icon.
4. **Change the network password** on the WI-FI screen. The one above is public.

- **Android:** use Chrome. After you install a certificate, Android shows "Network may be monitored". It does that for every
  certificate you add yourself. The first touch in the app switches to full screen.
- **iPhone and iPad:** use Safari. After installing the profile, also switch the certificate on in *Settings, General, About,
  Certificate Trust Settings*.
- An upright phone shows the app turned sideways.

Tested on a Galaxy S26 Ultra and an iPad.

### Your own Wi-Fi network

On the WI-FI screen the board can also join your home network. It is then at `https://zoompedal.local` too. That is a
separate address, so a Home Screen icon made for one does not open the other. The network `ZoomPedal` always stays on.

## Troubleshooting

| What you see | What to do |
|---|---|
| "No pedal" | Is the pedal on? Is its cable in the port marked `USB`? Is there 5 V on that port? See [HARDWARE.md](HARDWARE.md) |
| "Board not reachable" | The phone left the `ZoomPedal` network, often because it has no internet. Join it again and tell the phone to stay |
| The browser warns about the certificate | The certificate is not installed on this device, or the board got a new one |
| The app still shows the old version after an update | Close it completely and open it again. The WI-FI screen shows the version |
| "The pedal did not change the patch" | Check that the pedal's USB MIDI channel is OMNI or 1 |
| Forgot the Wi-Fi password | Hold `BOOT` for 5 seconds while the board runs. This erases all its Wi-Fi settings |

The board writes a log on the `COM` port at 115200 baud, for example with `arduino-cli monitor -p COM5 -c baudrate=115200`.
A good start ends like this:

```
Zoom remote 1.6.2
Wi-Fi: network "ZoomPedal", set up a phone at http://192.168.4.1
Pedal connected: ZOOM MS Plus Series (1686:07af)
```
