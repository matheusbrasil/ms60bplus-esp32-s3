// Simulated board + MS-60B+: same page files, same WebSocket messages, a pedal that behaves as the firmware analysis says.
//   node test/sim.mjs [port]     then open http://localhost:8060. The patches are made up; see demo_patches.mjs.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assets } from '../tools/build_web.mjs';
import { ZoomPatch, EffectSettings } from '../web/lib/ZoomPatch.js';
import { crc32, eight2seven, seven2eight } from '../web/lib/tools.js';
import { buildPatch, emptyPatch } from '../web/pedal.js';
import { patchBank } from './demo_patches.mjs';

const HDR = [0xF0, 0x52, 0x00, 0x6E], v7 = (v, n) => Array.from({ length: n }, (_, i) => (v >>> (7 * i)) & 0x7F);
const u7 = (d, o, n) => { let v = 0; for (let i = 0; i < n; i++) v += d[o + i] * 2 ** (7 * i); return v; };
const crc = d => v7((crc32(d) ^ 0xFFFFFFFF) >>> 0, 5);

export class SimPedal {
  constructor(out, effects) {
    this.out = out; this.effects = effects; this.program = 5; this.editor = false; this.corruptNextStore = false; this.ignoreErase = false; this.lsb = 0; this.settings = { autoSave: 0 };
    this.stored = patchBank(effects);
    this.load();
  }
  load() { this.edit = ZoomPatch.fromPatchData(this.stored[this.program]); }
  sx(...b) { this.out(Uint8Array.from([...HDR, ...b, 0xF7])); }
  param(slot, p, v) { this.sx(0x64, 0x20, 0, slot, p, ...v7(v, 5)); }
  changed() { this.sx(0x64, 0x26, 0, 0, ...v7(Math.floor(this.program / 10), 2), ...v7(this.program % 10, 2)); }
  turnKnob(slot, p, v) { this.apply(slot, p, v); if (this.editor) this.param(slot, p, v); }     // by hand, on the pedal
  footswitch(n) { this.program = n; this.load(); if (this.editor) this.changed(); }
  tunerSwitch(on) { if (this.editor) this.sx(0x64, on ? 0x0B : 0x0C); this.receive([...HDR, 0x64, on ? 0x0B : 0x0C, 0xF7]); }   // the footswitch
  apply(slot, p, v) {
    if (slot === 0x64) { if (p === 0) this.edit.prm2PatchVolume = v; if (p === 1) this.edit.currentEffectSlot = v; if (p === 2) this.edit.tempo = v; if (p === 15) this.settings.autoSave = v; return; }
    const e = this.edit.effectSettings[slot];
    if (!e) return;
    if (p === 0) e.enabled = !!v;
    else if (p === 1) {
      const d = this.effects.get(v);
      if (!d) return;                                   // not installed: nothing happens
      const s = new EffectSettings(e.parameters.length); s.id = v; s.enabled = true; d.params.forEach((q, i) => { s.parameters[i] = q.def; });
      this.edit.changeEffectInSlot(slot, s);
    } else e.parameters[p - 2] = v;
  }
  receive(m) {
    if (m[0] === 0xB0) { if (m[1] === 32) this.lsb = m[2]; return; }
    if (m[0] === 0xC0) { const n = this.lsb * 10 + m[1]; if (n < 100) setTimeout(() => this.footswitch(n), 30); return; }
    const c = m[4], s = m[5];
    if (c === 0x50 || c === 0x51) { this.editor = c === 0x50; this.sx(0, 0); }
    else if (c === 0x33) { this.out(Uint8Array.from([0xB0, 0, 0])); this.out(Uint8Array.from([0xB0, 32, Math.floor(this.program / 10)])); this.out(Uint8Array.from([0xC0, this.program % 10])); }
    else if (c === 0x28) { const d = seven2eight(m, 5, m.length - 2); setTimeout(() => { this.edit = ZoomPatch.fromPatchData(d); }, 40); }
    else if (c === 0x46) { const n = u7(m, 7, 2) * 10 + u7(m, 9, 2), d = this.stored[n]; this.sx(0x45, 0, 0, ...m.slice(7, 11), ...v7(848, 2), ...eight2seven(d), ...crc(d)); }
    else if (c === 0x45) {
      const n = u7(m, 7, 2) * 10 + u7(m, 9, 2), d = seven2eight(m, 13, 13 + 969), good = String([...m.slice(983, 988)]) === String(crc(d));
      if (good && !this.corruptNextStore) { this.stored[n] = d; if (n === this.program) this.load(); }
      this.corruptNextStore = false;
      this.sx(0, 0);
    } else if (c === 0x64) {
      if (s === 0x13) { const d = buildPatch(this.edit.clone()); this.sx(0x64, 0x12, 1, ...v7(848, 2), ...eight2seven(d), ...crc(d)); }
      else if (s === 0x30) this.sx(0x64, 0x31, ...this.stored.flatMap(d => [...ZoomPatch.fromPatchData(d).name.padEnd(28).slice(0, 28), 0, 0, 0, 0].map(x => typeof x === 'string' ? x.charCodeAt(0) & 0x7F : x)));
      else if (s === 0x0A) { const b = new Array(50).fill(0); const at = { 13: this.settings.autoSave, 39: 96 }; for (const k in at) b[k - 6] = at[k]; this.sx(0x64, 0x09, ...b); }
      else if (s === 0x0B) { clearInterval(this.tuner); let n = 0; this.tuner = setInterval(() => { this.out(Uint8Array.from([0xB0, 98, 7])); const k = Math.round(20 * Math.exp(-n / 8) * Math.cos(n++ / 2)); this.out(Uint8Array.from([0xB0, 99, k ? 64 + Math.sign(k) * 13 + k : 64])); }, 90); }
      else if (s === 0x0C) clearInterval(this.tuner);
      else if (s === 0x1F) {   // erase one patch: no answer, and the old bytes behind the short empty patch stay
        const n = u7(m, 6, 2) * 100 + u7(m, 8, 2) * 10 + u7(m, 10, 2);
        if (n < 100 && !this.ignoreErase) setTimeout(() => { const d = Uint8Array.from(this.stored[n]); d.set(emptyPatch().slice(0, 168)); this.stored[n] = d; this.program = n; this.load(); if (this.editor) this.changed(); }, 120);
      }
      else if (s === 0x20) { this.apply(m[7], m[8], u7(m, 9, 5)); this.sx(0x64, 0x20, 1); }
    }
  }
}

const frame = (op, data) => { const n = data.length, h = n < 126 ? [0x80 | op, n] : [0x80 | op, 126, n >> 8, n & 255]; return Buffer.concat([Buffer.from(h), data]); };
export function start(port = 0, makePedal = (out, effects) => new SimPedal(out, effects)) {
  const files = new Map(assets().map(a => [a.path, a]));
  const effects = new Map(Object.entries(JSON.parse(files.get('/effects.json').data)).map(([k, v]) => [parseInt(k, 16), v]));
  const clients = new Set(), sent = [];
  const all = (op, d, except) => { for (const c of clients) if (c !== except) c.write(frame(op, d)); };
  const pedal = makePedal(m => all(2, Buffer.from([1, ...m])), effects, msg => all(1, Buffer.from(JSON.stringify({ t: 'blocked', msg }))));
  const sim = { pedal, sent, effects, plugged: true };
  const status = () => all(1, Buffer.from(JSON.stringify({ t: 'status', version: 'sim', pedal: sim.plugged, product: 'ZOOM MS-60B+', pid: 0x07A1, error: '', clients: clients.size, apIp: '192.168.4.1', staIp: '', staSsid: '' })));
  sim.plug = on => { sim.plugged = on; status(); };
  const server = http.createServer((q, r) => {
    if (q.url === '/api/token') return r.end('simtoken');
    if (q.url === '/api/wifi') { q.resume(); r.end('{"ok":true}'); return; }
    const a = files.get(q.url === '/' ? '/index.html' : q.url);
    if (!a) { r.statusCode = 404; return r.end(); }
    r.setHeader('Content-Type', a.type); r.setHeader('Cache-Control', 'no-store'); r.end(a.data);
  });
  server.on('upgrade', (q, s) => {
    const key = createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    let buf = Buffer.alloc(0);
    s.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 6) return;
        let n = buf[1] & 127, o = 2;
        if (n === 126) { n = buf.readUInt16BE(2); o = 4; }
        if (buf.length < o + 4 + n) return;
        const op = buf[0] & 15, mask = buf.subarray(o, o + 4), p = Buffer.from(buf.subarray(o + 4, o + 4 + n)).map((x, i) => x ^ mask[i % 4]);
        buf = buf.subarray(o + 4 + n);
        if (op === 8) return s.end();
        if (!clients.has(s)) {
          if (op !== 1 || String(p) !== 'hello simtoken') return s.destroy();
          clients.add(s); pedal.editor = true; status();
          continue;
        }
        if (op === 1) s.write(frame(1, Buffer.from('{"t":"pong"}')));
        if (op === 2) { sent.push(p.toString('hex')); all(2, Buffer.concat([Buffer.from([2]), p]), s); if (sim.plugged) pedal.receive(new Uint8Array(p)); }
      }
    });
    const gone = () => { if (clients.delete(s)) { if (!clients.size) { pedal.editor = false; clearInterval(pedal.tuner); } status(); } };
    s.on('close', gone); s.on('error', gone);
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => { sim.port = server.address().port; sim.stop = () => { clearInterval(pedal.tuner); clients.forEach(c => c.destroy()); server.close(); }; ok(sim); }));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log('http://localhost:' + (await start(+(process.argv[2] ?? 8060))).port);
