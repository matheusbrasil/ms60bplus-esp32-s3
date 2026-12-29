# Development

## How it works

```
 phone, tablet, PC                      ESP32-S3                             MS-60B+
+-------------------+   Wi-Fi    +----------------------------+    USB    +-----------+
| app (web/)        |  HTTPS +   | web server, app files      |   MIDI    |           |
| pedal.js: all the |  WebSocket | pedal_guard.h: allowlist   |  (host)   |           |
| pedal logic       | <--------> | USB MIDI host              | <-------> |           |
+-------------------+            +----------------------------+           +-----------+
```

The board is a relay. It passes complete MIDI messages between the pages and the pedal, and refuses everything that is not on
its list. All knowledge about patches and effects is in the app.

| Path | What it is |
|---|---|
| `firmware/zoom_remote/usb_midi_host.*` | USB host for the pedal |
| `firmware/zoom_remote/midi_codec.h` | USB-MIDI packets to complete messages and back |
| `firmware/zoom_remote/pedal_guard.h` | The list of allowed messages |
| `firmware/zoom_remote/web_server.*` | HTTPS and WebSocket for the app, plain HTTP for the set-up page |
| `firmware/zoom_remote/wifi_link.*` | The board's own network, and joining yours |
| `firmware/zoom_remote/config.h` | Version, network name, default password |
| `web/pedal.js` | Pedal logic, without any page code |
| `web/app.js`, `index.html`, `style.css` | The screens |
| `web/effects.json` | Effects: names, knobs, ranges, DSP loads |
| `web/setup.html` | The certificate page on port 80 |
| `web/lib/` | Patch format code from zoom-explorer |
| `tools/` | Certificate, packing the app, optional pictures |
| `test/` | Simulator, tests, tools for a pedal on this computer |

Good to know:

- Pages first fetch `/api/token`, then send `hello <token>` on the WebSocket. ESP-IDF 6.1 does not ask the program before it
  accepts a WebSocket, so this is what keeps other web sites out.
- The app is stored on the phone by a service worker. Its version is a hash of all files, so a new build replaces it as a
  whole.
- `TCP_NODELAY` is on, because the server library sends each WebSocket message in two pieces.
- Web app manifest: `standalone`, with full screen on the first touch. `fullscreen` left an empty strip on the tested phone.

## Try it without a board

```
node test/sim.mjs
```

Open `http://localhost:8060`. It is the real app with a simulated pedal and 100 made-up patches. To use your own patches, point
`SIM_PATCHES` at a folder of `.zptc` files:

```powershell
$env:SIM_PATCHES = 'C:\my patches'; node test/sim.mjs
```

## Try it with a pedal on this computer (Windows)

```
node test/bridge.mjs 8061
```

The pedal is connected to the computer by USB, and Python 3 is needed. Only reading and the tuner get through. With `live` at the
end, changes to the current sound do too, but only while AUTO SAVE is off; saving, erasing and AUTO SAVE are always refused.

## Tests

```
node --test test/pedal.test.mjs
clang++ -std=c++17 test/host_test.cpp -o host_test
./host_test test/sent_messages.txt
```

The first runs `pedal.js` against the simulated pedal and writes every message it sent to `test/sent_messages.txt`. The second
checks the packet code, that the guard lets all those messages through, and that it refuses dangerous ones. The tests do not
cover `app.js`: open every screen in the simulator after changing it.

After any change in `web/`, run `build.ps1` or `node tools/build_web.mjs`, which packs the app into the firmware.

## The pedal's own pictures

The app can show the pictures that the pedal shows for each effect. They are ZOOM's artwork, so they are not in this
repository. If you have the `.ZD2` and `.ZIC` files of your own pedal in a folder:

```
node tools/build_icons.mjs path/to/folder
```

Then build again. Do not publish the resulting `web/icons.png` and `web/icons.json`; Git ignores them.

## Your own effects

Put them into `web/effects_mine.json`, which Git also ignores. The key is the effect id in hexadecimal:

```json
{
  "09001234": {
    "name": "MY FX", "load": 40, "custom": true,
    "params": [
      { "name": "Drive", "max": 100, "def": 50 },
      { "name": "Mode", "max": 1, "def": 0, "labels": ["A", "B"] }
    ]
  }
}
```

`load` is the effect's DSP load; a patch may use 270 in all. Effects with the same `group` cannot be used together in one patch.

## Never publish

`firmware/zoom_remote/tls_cert.h`, `certs/` and `build/` (your board's private key), `web/icons.*` (ZOOM's artwork). All of them
are in `.gitignore`.
