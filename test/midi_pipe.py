"""The real pedal on this PC's USB as a pipe for bridge.mjs: hex lines in, hex lines out.
Only reads and tuner on/off get through. With "live": also patch changes and edits of the current sound, but only while
the pedal reports AUTO SAVE off. Saving, AUTO SAVE, stored settings and file or firmware commands are always refused."""
import sys, threading, time
import winmidi

HDR = bytes([0xF0, 0x52, 0x00, 0x6E])
ALLOWED = {(0x50,), (0x51,), (0x33,), (0x64, 0x0A), (0x64, 0x13), (0x64, 0x14), (0x64, 0x30), (0x64, 0x0B), (0x64, 0x0C)}
LIVE = 'live' in sys.argv
lock = threading.Lock()
state = {'autosave': None}
def say(kind, b):
    with lock: sys.stdout.write(kind + b.hex() + '\n'); sys.stdout.flush()
def allowed(m):
    if m[:4] != HDR or m[-1] != 0xF7: return False
    b = tuple(m[4:-1])
    return b in ALLOWED or (len(b) == 7 and b[:3] == (0x46, 0, 0) and all(x < 10 for x in b[3:]))


def live(m):   # changes only what is heard now; same limits as pedal_guard.h, minus everything that is kept
    if m[0] == 0xC0: return len(m) == 2 and m[1] < 10
    if m[0] == 0xB0: return len(m) == 3 and (m[1:] == b'\0\0' or (m[1] == 32 and m[2] < 10))
    if m[:4] != HDR or m[-1] != 0xF7 or any(x & 0x80 for x in m[1:-1]): return False
    if m[4] == 0x28: return len(m) == 976
    if m[4:7] != b'\x64\x20\x00' or len(m) != 15: return False
    slot, param, v = m[7], m[8], sum(x << 7 * i for i, x in enumerate(m[9:14]))
    if slot < 6: return param <= 13
    return slot == 0x64 and (param == 1 and v < 6 or param == 2 and 40 <= v <= 250)


class Port(winmidi.Zoom):
    def _on(self, h, msg, inst, p1, p2):
        if msg == 0x3C3:
            v = p1 or 0
            if (v & 0xFF) < 0xF8:
                with self.cv: self.q.append(bytes((v >> (8 * i)) & 0xFF for i in range(2 if v & 0xE0 == 0xC0 else 3))); self.cv.notify_all()
            return
        super()._on(h, msg, inst, p1, p2)


z = Port('ZOOM')
if not z.identity() or z.dev != 0x6E: raise SystemExit('This is not an MS Plus pedal, or it did not answer')
def reader():
    while True:
        m = z.recv(1)
        if m:
            if m[:6] == HDR + b'\x64\x09': state['autosave'] = m[13]
            say('<', m)
def watch():   # AUTO SAVE can also be switched on the pedal
    while True: put(HDR + b'\x64\x0a\xf7'); time.sleep(2)
def put(m):
    with sending:
        if m[0] < 0xF0: winmidi.wm.midiOutShortMsg(z.hout, int.from_bytes(m, 'little'))
        else: z._send_raw(m)
sending = threading.Lock()
threading.Thread(target=reader, daemon=True).start()
if LIVE: threading.Thread(target=watch, daemon=True).start()
sys.stderr.write('pedal ready\n'); sys.stderr.flush()
try:
    for line in sys.stdin:
        m = bytes.fromhex(line.strip())
        if allowed(m) or (LIVE and state['autosave'] == 0 and live(m)): put(m)
        else: say('!', m)
finally:
    put(HDR + bytes([0x51, 0xF7]))
