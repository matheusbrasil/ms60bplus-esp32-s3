// The real page with the real pedal, this PC in the board's place: node test/bridge.mjs [port] [live]
// midi_pipe.py lets only reads and tuner on/off through; with "live" also changes to the current sound, never saving.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { start } from './sim.mjs';

const py = spawn('py', ['-u', fileURLToPath(new URL('midi_pipe.py', import.meta.url)), ...process.argv.slice(3)], { stdio: ['pipe', 'pipe', 'inherit'] });
py.on('exit', c => { console.log('The pedal connection ended', c); process.exit(1); });
const sx = (...b) => Uint8Array.from([0xF0, 0x52, 0, 0x6E, ...b, 0xF7]), hex = m => Buffer.from(m).toString('hex');
const t0 = Date.now(), log = (d, h) => console.log(((Date.now() - t0) / 1000).toFixed(2), d, h.length > 40 ? h.slice(0, 40) + '...' : h);
const sim = await start(+(process.argv[2] ?? 8061), (out, effects, blocked) => {
  createInterface({ input: py.stdout }).on('line', l => {
    if (l[0] === '!') { log('BLOCKED', l.slice(1)); return blocked(l.slice(1, 60)); }
    if (!l.startsWith('<f052006e6409')) log('pedal', l.slice(1)); out(Uint8Array.from(Buffer.from(l.slice(1), 'hex')));
  });
  let editor = false;
  return {
    receive(m) { log('page ', hex(m)); py.stdin.write(hex(m) + '\n'); },
    set editor(on) { if (on !== editor) { editor = on; this.receive(sx(on ? 0x50 : 0x51)); } },
    get editor() { return editor; },
  };
});
console.log('http://localhost:' + sim.port);
