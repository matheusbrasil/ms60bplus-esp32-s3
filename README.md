# Wi-Fi remote for the ZOOM MS-60B+ (ESP32-S3)

An ESP32-S3 board plugs into the pedal's USB port and serves an app over Wi-Fi. Any phone, tablet or computer with a
browser can then read and control the pedal: chain, knobs, patches, tempo, tuner. Everything is stored on the board, so
there is no app store and no internet needed.

> **Unofficial project, not made or supported by ZOOM.** It contains no ZOOM firmware, effects, pictures or patches. It has
> been tested on **one MS-60B+**, which runs the
> [unofficial community test firmware](https://github.com/matheusbrasil/unofficial-zoom-ms60bplus-firmware) 8E2. The app
> uses commands of the official firmware 1.20, but it has not been tried on a pedal with the official firmware. Export
> patches you care about before you change them.

![The PLAY screen: four effects as tiles, previous and next patch, tuner](docs/images/play.png)

| | |
|---|---|
| ![EDIT: the knobs of one effect](docs/images/edit.png) | ![ADD: effects by category](docs/images/add.png) |
| ![PATCHES: all patches by name](docs/images/patches.png) | ![The tuner](docs/images/tuner.png) |

The pictures show the pedal's factory presets in this project's simulator, which runs the same app as the board.

## What it does

- **Play:** effects on and off, drag to reorder, previous and next patch, tempo, tuner
- **Edit:** every knob, bypass, replace, move, remove, save; rename, export (`.zptc`), import and erase patches
- **Add:** all effects by category, with the DSP room each one needs; refuses what the pedal cannot take
- **Patches:** all 100 by name
- **Live both ways:** knobs and footswitches used on the pedal show up in the app, and several devices can be open at once

Nothing is stored in the pedal until you tap Save, unless AUTO SAVE is on. Import and Erase also write to the pedal, each
after a warning. [Every screen explained](docs/USING.md)

## What it cannot do

- **Set OUTPUT VOLUME.** The pedal has no MIDI command for it, so the app only shows it.
- **Reach the pedal without the cable.** Only the link between board and phone is wireless.
- **USB audio.** The connection is MIDI only.
- Set R OUT POSITION, or install effects.

## What you need

| Part | Notes |
|---|---|
| ESP32-S3 board **N16R8** (16 MB flash, 8 MB PSRAM) with two USB-C ports | Tested: a board of the **YD-ESP32-S3** type, module marked `ESP32-S3-N16R8`, ports marked `USB` and `COM` |
| USB cable from the board's `USB` port to the pedal | A data cable, not a charge-only one |
| USB charger or computer on the board's `COM` port | Powers the board |
| The pedal's own power adapter | |
| Soldering iron | On the tested board, **one pad has to be closed** so that the pedal's USB port gets 5 V |

**[Hardware guide: the board and the USB-OTG solder pad](docs/HARDWARE.md)**

## Get started

1. [Check the board and close the `USB-OTG` pad](docs/HARDWARE.md)
2. [Build, flash and set up your phone](docs/INSTALL.md)
3. [Use it](docs/USING.md)

There is no ready-made firmware file to download, on purpose: each build holds its own private key for HTTPS, and sharing
one would share the key.

Want to look first? With Node.js 22 or later, `node test/sim.mjs` runs the app with a simulated pedal at
`http://localhost:8060`. It needs no board and no pedal.

## Safety

- The board only passes messages on a short list
  ([`pedal_guard.h`](firmware/zoom_remote/pedal_guard.h)). Firmware update, raw memory and file commands never reach the
  pedal, whatever a page sends.
- After every save the app reads the patch back and compares it, because the pedal answers "OK" even to a damaged one.
- Web pages from other sites cannot use the board. Anyone on its Wi-Fi can, so **change the default password**, which is
  public in this repository.

## Documentation

| | |
|---|---|
| [HARDWARE.md](docs/HARDWARE.md) | Board model, soldering, wiring, checks |
| [INSTALL.md](docs/INSTALL.md) | Build, certificate, flash, phone set-up, troubleshooting |
| [USING.md](docs/USING.md) | Every screen, with pictures |
| [PROTOCOL.md](docs/PROTOCOL.md) | The pedal's MIDI messages that the app uses |
| [DEVELOPMENT.md](docs/DEVELOPMENT.md) | How the code is organised, tests, simulator, your own effects and pictures |

Related: [analysis of the MS-60B+ firmware](https://github.com/matheusbrasil/firmware-ms60bplus-analysis),
[CUSTOMIR effects](https://github.com/matheusbrasil/customir) (these need the community test firmware).

## Credits and license

[MIT](LICENSE). The patch format code in `web/lib` is from [zoom-explorer](https://github.com/thammer/zoom-explorer),
copyright Thomas Hammer, also [MIT](web/lib/LICENSE-zoom-explorer.txt); the effect list in `web/effects.json` started from
its effect map. Protocol knowledge also builds on [zoom-zt2](https://github.com/mungewell/zoom-zt2) and
[stomphacks](https://github.com/thammer/stomphacks).

ZOOM and MS-60B+ are trademarks of ZOOM Corporation, named here only to say what this works with. Use at your own risk.
