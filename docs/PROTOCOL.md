# The pedal's MIDI messages used here

What the app sends to the MS-60B+ and what comes back. The facts come from analysing firmware 1.20
([firmware-ms60bplus-analysis](https://github.com/matheusbrasil/firmware-ms60bplus-analysis)), from the projects named under
[Credits](../README.md#credits-and-license), and from watching one pedal. `pedal_guard.h` is the exact list of what the board
lets through; `web/pedal.js` is the code that uses it.

## Basics

- The pedal is a class-compliant USB-MIDI device: vendor `1686`. The tested pedal reports product `07af`, "ZOOM MS Plus
  Series"
- ZOOM messages are `F0 52 00 6E <command> ... F7`. Below, only the part between `6E` and `F7` is shown
- **2x7** is a number in two 7-bit bytes, low byte first; **5x7** the same in five bytes
- A **patch** is 848 bytes. In a message its 8-bit bytes are packed into 7-bit ones (970 bytes), followed by a CRC-32 as 5x7
- Patch numbers count from 0 in messages and from 1 on the screen. They are sent as hundreds, tens and units, each 2x7
- **Slots** count from the output side: slot 0 is the last effect of the chain

## Reading

| Send | Answer |
|---|---|
| `33` | The current patch as normal MIDI: CC 0 = 0, CC 32 = tens, Program Change = units |
| `46 <hundreds> <tens> <units>` | `45 ...`: that stored patch |
| `64 13` | `64 12 01 ...`: the current sound, with unsaved changes |
| `64 30` | `64 31 ...`: all 100 names, 32 bytes each |
| `64 0A` | `64 09 ...`: global settings. Counted from `F0` = 0, byte 13 is AUTO SAVE and byte 39 is OUTPUT VOLUME |

## Editor mode

`50` switches it on, `51` off. While it is on, the pedal reports what is done on the pedal itself. The board keeps it on as
long as a page is open.

| From the pedal | Meaning |
|---|---|
| `64 20 00 <slot> <parameter> <value 5x7>` | A knob, on/off, or a system value changed |
| `64 26 00 00 ...` | Another patch was loaded |
| `64 0B`, `64 0C` | The tuner was opened, closed |

## Changing the current sound

| Send | Effect |
|---|---|
| `64 20 00 <slot> 00 <0 or 1>` | Effect off, on |
| `64 20 00 <slot> 01 <effect id>` | Loads another effect into the slot |
| `64 20 00 <slot> <2 to 13> <value>` | A knob, starting with the first one at 2 |
| `64 20 00 64 01 <slot>` | The effect shown on the pedal's screen |
| `64 20 00 64 02 <40 to 250>` | Tempo. The pedal does not check the range |
| `64 20 00 64 0F <0 or 1>` | AUTO SAVE |
| `28 <patch>` | Replaces the whole current sound. No answer when it works |
| CC 0 = 0, CC 32 = tens, Program Change = units | Selects a stored patch |

The app moves, adds and removes effects by reading the current sound, changing it and sending it back with `28`.

## Writing to the pedal's memory

| Send | Effect |
|---|---|
| `45 <hundreds> <tens> <units> <length 2x7> <patch> <CRC 5x7>` | Stores a patch. The answer is `00 00` **even when the CRC is wrong** and nothing was stored, so read it back |
| `64 1F <hundreds> <tens> <units>` | Erases one patch, the same routine as MENU > ERASE PATCH. No answer |

> **`64 1E` is one digit away and erases ten patches at once.** The board refuses it. Do not send it from your own tools.

An erased patch is a 168-byte patch with the name `Empty`; the old bytes behind it can stay. The pedal takes any patch with
that name for a free one.

## Tuner

`64 0B` opens it and `64 0C` closes it, in both directions. While it is open the pedal sends:

- **CC 98**, the note: 0 = A, 1 = A#, up to 11 = G#; 12 = no note
- **CC 99**, the needle: 64 = in tune. It is not linear: 50 and 78 are 1 cent flat and sharp, 6 and 122 are 45 cents. The
  whole table is in `web/pedal.js`

## Things the pedal cannot do over MIDI

- **OUTPUT VOLUME** can be read, but firmware 1.20 has no command to set it.
- **Patch level:** the pedal stores a level per patch and accepts it over MIDI (`64 20 00 64 00`), but no code was found in
  1.20 that applies it to the sound. The app leaves it out.

## `.zptc` files

A `.zptc` file is the patch's `PTCF` block. Bytes 4 to 7 hold its length; anything after that is left over. The effect ids
stand twice, in a list from byte 36 on and in the block `EDTB`, and must agree.
