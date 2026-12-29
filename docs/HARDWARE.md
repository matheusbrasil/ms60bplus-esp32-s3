# Hardware

## The board

| | |
|---|---|
| Module | **ESP32-S3-N16R8**: 16 MB flash, 8 MB octal PSRAM |
| Board | **YD-ESP32-S3** type (VCC-GND Studio design, or a copy of it). The back only says `ESP32-S3` |
| Ports | Two USB-C ports, marked `USB` and `COM` on the back |
| Buttons | `RST` and `BOOT` |
| Solder pads | `USB-OTG` on the back, `IN-OUT` on the front |

This is the board the project was tested on. Its maker is not printed on it; it was identified by its layout and markings.
Another ESP32-S3 board can work if it has 16 MB flash, octal PSRAM, the chip's own USB on a connector (GPIO19 and GPIO20),
and a way to put 5 V on that connector. Boards with less memory need other build settings.

![Front and back of the board, with the USB-OTG pads marked](images/board.svg)

*Simplified drawing, not to scale. Go by the printed names on your board.*

## Which port does what

| Port | Connect | Why |
|---|---|---|
| `COM` | A USB charger, or a computer | Powers the board; used for flashing and for the log |
| `USB` | **Only the pedal** | The ESP32-S3 is the USB host here, the part a computer normally plays |

## Why the USB-OTG pad has to be closed

A USB host must supply 5 V to the device. As delivered, this board does not: its `USB` port is made for being plugged into a
computer, which brings its own 5 V. The pedal then notices nothing on its USB port, and the app stays at "No pedal".

The two small pads marked **`USB-OTG`** on the back are an open bridge between the 5 V lines of the two USB-C ports. Joined
with solder, the 5 V that comes in on `COM` also goes out on `USB`. The firmware cannot do this; there is no switch for it on
the board.

### Soldering it

1. **Unplug both cables.**
2. Find the two pads beside the word `USB-OTG` on the back.
3. With a fine tip, put a small blob of solder across the two pads so that it joins them. It must touch nothing else.
4. **Leave `IN-OUT` on the front open.** It is a different bridge and is not needed.
5. Check with a multimeter, still unplugged:
   - between the two `USB-OTG` pads: it beeps
   - between either pad and `GND`: no lasting beep. If there is one, remove the solder and look for a short circuit
6. Power the board on `COM` only and measure between a `USB-OTG` pad and `GND`: about 5 V.

If you have not soldered pads this small before, a phone or electronics repair shop can do it in minutes. To undo it, remove
the solder with desoldering braid.

> **After soldering, never plug a computer or charger into the `USB` port while `COM` has power.** The two 5 V supplies
> would be connected to each other.

### Without soldering

A USB-C hub or OTG adapter with its **own power input** can supply the 5 V instead. This was not tested successfully here:
the one adapter that was tried powered the pedal, but its data did not reach the board.

## Connecting the pedal

1. Power the pedal from its **own adapter**.
2. Connect the pedal to the board's `USB` port. A plain USB-C to USB-C data cable worked here.
3. Power the board on its `COM` port.

| The pedal shows | Meaning |
|---|---|
| "USB CABLE / No data support." | It gets 5 V, but no host is talking to it. Check that the board is running this firmware and that the cable carries data |
| Nothing about USB | Normal when the board is connected. If the app says "No pedal", there is no 5 V: check the `USB-OTG` pad |

The board's log on `COM` shows what it senses on the `USB` port; see [INSTALL.md](INSTALL.md#troubleshooting).
