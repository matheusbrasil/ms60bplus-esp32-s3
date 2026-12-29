# Using the app

The app is made for a phone held sideways. Nothing scrolls: lists that do not fit are split into pages, and you swipe. The
dot at the bottom left shows the connection.

The pictures show the pedal's factory presets in the simulator, which runs the same app as the board. The effects are drawn
as plain pedals because ZOOM's pictures are not part of this project;
[you can add them from your own pedal](DEVELOPMENT.md#the-pedals-own-pictures).

**When is something stored?** Knobs, on/off, the order of effects and the name change the sound you hear now. They are only
kept when you tap **Save**, unless AUTO SAVE is on in the pedal. **Import** and **Erase** write to the pedal's memory at once,
after a warning.

## PLAY

![PLAY](images/play.png)

- Tap a tile to switch the effect on or off. The lamp shows the state
- Hold a tile and drag it to change the order. Input is left, output is right
- The pencil opens the effect in EDIT; the last tile adds one
- PREV and NEXT change the patch and show where they lead

## EDIT

![EDIT](images/edit.png)

- Tap an effect to see its knobs, then drag a knob
- The pedal's screen follows the effect you edit, and the app follows when you choose another one on the pedal
- **Bypass**, **Replace**, the arrows (move) and the bin (remove) work on the marked effect
- **DSP** shows how much of the pedal's processing room the patch uses, out of 270
- **Save** stores the patch in its place, after asking for the name

### Rename, export, import, erase

| | |
|---|---|
| Name (pencil) | Renames the patch. Save keeps it |
| **Export** | Saves the current patch as a `.zptc` file on your device |
| **Import** | Replaces the current patch with a `.zptc` file, after a warning. Damaged files, files for another pedal and patches the pedal cannot run are refused |
| **Erase** | Empties the patch, like ERASE PATCH in the pedal's own menu, after a warning |

![The warning before erasing](images/erase-warning.png)

Erasing cannot be undone, so export the patch first if you may want it back. When you build a new sound in an empty patch,
Save asks for a name, because the pedal treats every patch called "Empty" as free.

## ADD

![ADD](images/add.png)

All effects by category. The number is the DSP room an effect needs. Effects that do not fit are refused with the reason: no
DSP room, six effects already, or a second amp.

The list holds the MS-60B+'s own effects and [CUSTOMIR1-3](https://github.com/matheusbrasil/customir), which work only with
the unofficial community test firmware. An effect that is not installed in your pedal is not added, and the chain stays as it
was.

## PATCHES

![PATCHES](images/patches.png)

All 100 patches by name. Tap one to load it.

## PEDAL

![PEDAL](images/pedal.png)

- **BPM** of the current patch, 40 to 250
- **AUTO SAVE** on or off
- **OUTPUT VOLUME** is only shown. The pedal has no MIDI command to set it
- **TUNER** opens the tuner

## Tuner

![Tuner](images/tuner.png)

This is the pedal's own tuner, shown on your device. It opens on both sides, whether you start it here or with the pedal's
footswitch.

## WI-FI

![WI-FI](images/wifi.png)

Shows the board's address, software version and response time. Here you change the password of the network `ZoomPedal` and let
the board join your own network. Saving restarts the board.
