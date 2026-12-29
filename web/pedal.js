// MS-60B+ protocol over the board's WebSocket. No DOM in here: test/ runs this file in Node against a simulated pedal.
//
// Slots: the pedal numbers a chain from the output side, so slot 0 is the effect shown last. `fx` is in the order shown
// on the pedal's screen (left = input) and each entry carries its own slot number.
import { ZoomPatch, EffectSettings } from './lib/ZoomPatch.js';
import { crc32, eight2seven, seven2eight } from './lib/tools.js';
import { setLogLevel, LogLevel } from './lib/Logger.js';
setLogLevel(LogLevel.Error);

export const MAX_FX = 6, NUM_PATCHES = 100, DSP_LIMIT = 270;
const PATCH_BYTES = 848, EMPTY_BYTES = 168, PACKED = 970, NAME_BYTES = 32;
const CATS = ['', 'DYN', 'FILTER', 'DRIVE', 'PREAMP', 'AMP', 'MOD', 'PITCH', 'SYNTH', 'SFX', 'DELAY', 'REVERB'];
export const catOf = id => CATS[id >>> 24] ?? 'SFX';
export const cleanName = n => n.replace(/\0/g, ' ').replace(/\s+/g, ' ').trim();   // two 10-character screen lines

const sleep = ms => new Promise(r => setTimeout(r, ms));
const zoom = (...b) => Uint8Array.from([0xF0, 0x52, 0x00, 0x6E, ...b, 0xF7]);
const v7 = (v, n) => Array.from({ length: n }, (_, i) => (v >>> (7 * i)) & 0x7F);
const u7 = (d, o, n) => { let v = 0; for (let i = 0; i < n; i++) v += d[o + i] * 2 ** (7 * i); return v; };
const isZoom = (m, ...b) => m[0] === 0xF0 && m[1] === 0x52 && m[3] === 0x6E && b.every((x, i) => m[4 + i] === x);
const patchAddress = n => [...v7(Math.floor(n / 10), 2), ...v7(n % 10, 2)];
const crcBytes = data => v7((crc32(data) ^ 0xFFFFFFFF) >>> 0, 5);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function unpackPatch(msg, offset) {
  if (msg.length < offset + PACKED + 6) throw new Error('The pedal sent an incomplete patch');
  const data = seven2eight(msg, offset, offset + PACKED - 1);
  if (!same([...msg.slice(offset + PACKED, offset + PACKED + 5)], crcBytes(data))) throw new Error('A patch arrived damaged (checksum)');
  return data;
}
export function buildPatch(patch) {
  const d = patch.buildPTCFChunk(NAME_BYTES);
  if (!d || d.length > PATCH_BYTES) throw new Error('This patch could not be encoded');
  const out = new Uint8Array(PATCH_BYTES);
  out.set(d);
  return out;
}

// What the pedal's own MENU > ERASE PATCH leaves, byte for byte; after these 168 bytes old data can stay (firmware 1.20, c020b988). The pedal knows a free patch by
// this name, for example when NEW PATCH looks for one.
export function emptyPatch() {
  const d = new Uint8Array(PATCH_BYTES), put = (at, ...x) => d.set(x.flatMap(v => typeof v === 'string' ? [...v].map(c => c.charCodeAt(0)) : [v]), at);
  put(0, 'PTCF', EMPTY_BYTES); put(8, 2); put(12, 1); put(18, 8); put(26, 'Empty     ');
  put(40, 'TXJ1'); put(48, 'TXE1'); put(56, 'EDTB', 24); put(64, 1);
  put(88, 'PRM2', 32); put(105, 0x80, 0x0C); put(126, 0x80, 0x07);   // tempo 120
  put(128, 'NAME', 32); put(136, 'Empty'.padEnd(28));
  return d;
}

// A .zptc file as a patch that this pedal can play, or an error that says what is wrong with it.
export function readPatchFile(data, effects) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength), damaged = 'This patch file is damaged';
  if (data.length < 48 || String.fromCharCode(...data.slice(0, 4)) !== 'PTCF') throw new Error('This is not a .zptc patch file');
  const length = v.getUint32(4, true);
  if (length < 64 || length > data.length || length > PATCH_BYTES) throw new Error(damaged);
  if (!(v.getUint32(16, true) & 0x00080000)) throw new Error('This patch was made for another pedal, not the MS-60B+');
  if (v.getUint32(12, true) < 1 || v.getUint32(12, true) > MAX_FX) throw new Error(damaged);
  let p;
  try { p = ZoomPatch.fromPatchData(data.slice(0, length)); buildPatch(p); } catch { throw new Error(damaged); }
  if (p.effectSettings?.length !== v.getUint32(12, true) || !(p.tempo >= 40 && p.tempo <= 250)) throw new Error(damaged);
  if (p.effectSettings.some((e, i) => e.id !== v.getUint32(36 + 4 * i, true))) throw new Error(damaged);   // the list at the start of the file
  const groups = new Set();
  let load = 0;
  for (const e of p.effectSettings) {
    if (e.id === 0) continue;
    const d = effects.get(e.id);
    if (!d) throw new Error(`This patch uses an effect that this app does not know (${e.id.toString(16).padStart(8, '0')})`);
    if (d.params.some((q, i) => (e.parameters[i] ?? 0) > q.max)) throw new Error(`${damaged}: ${d.name} has a value out of range`);
    for (const g of [e.id >>> 24 === 5 && 'amp', d.group]) if (g) { if (groups.has(g)) throw new Error(`This patch has more than one ${g}`); groups.add(g); }
    load += d.load;
  }
  if (load > DSP_LIMIT) throw new Error('This patch needs more DSP room than the pedal has');
  return p;
}

// Global settings snapshot (64 09). Indexes count from F0. A value outside its range is reported as null, not guessed.
function parseSettings(m) {
  const at = (i, max) => m.length > i + 1 && m[i] <= max ? m[i] : null;
  return { autoSave: at(13, 1), eco: at(24, 1), outputVolume: at(39, 120) };
}

const NEEDLE = [50, 49, 48, 47, 46, 45, 44, 43, 42, 41, 40, 38, 36, 34, 32, 30, 28, 26, 24, 22, 20, 18, 16, 13, 10, 6];
const CENTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 38, 41, 45];

export class Pedal {
  constructor(effects, url) {
    this.effects = effects;      // Map id -> {name, load, params:[{name,max,def,labels?}]}
    this.url = url;
    this.link = 'connecting';    // connecting | offline | nopedal | reading | ready
    this.error = '';
    this.board = null;           // the board's last status message
    this.patch = null;           // ZoomPatch of the edit buffer
    this.stored = null;          // bytes of the stored version of the current patch
    this.program = -1;
    this.names = [];
    this.settings = null;
    this.tuner = { on: false, note: 12, needle: 64 };   // note 0-11 = A to G#, 12 = nothing heard
    this.tunerAsked = 0;
    this.selectAsked = 0;
    this.unanswered = false;
    this.pingAt = 0;
    this.times = { board: [], pedal: [] };
    this.busy = false;           // a chain change or a save is running
    this.waiters = new Set();
    this.listeners = new Set();
    this.pending = new Map();    // latest unsent value per control
    this.queue = Promise.resolve();
  }
  on(fn) { this.listeners.add(fn); }
  emit(what, detail) { for (const f of this.listeners) f(what, detail); }
  fail(e) { this.emit('error', e?.message ?? String(e)); }

  // ---- link -------------------------------------------------------------------------------------------------------
  async open() {
    clearTimeout(this.retry);
    this.closed = false;
    // Chrome makes a page with many failed WebSockets wait seconds for the next one. So once the board did not answer, it is
    // first asked for the token, and a socket is only opened when it is back.
    const attempt = this.attempt = {};
    let token;
    if (this.unanswered) {
      try { token = await this.token(); } catch { if (attempt === this.attempt && !this.closed) this.lost(); return; }
      if (attempt !== this.attempt || this.closed) return;
    }
    this.unanswered = true;      // until its first message
    const ws = this.ws = new WebSocket(this.url), opened = new Promise(ok => { ws.onopen = ok; });
    let greeted = false;
    ws.binaryType = 'arraybuffer';
    this.alive = Date.now();
    this.pingAt = 0;
    ws.onmessage = e => { if (ws !== this.ws) return; this.alive = Date.now(); typeof e.data === 'string' ? this.onText(e.data) : this.onBinary(new Uint8Array(e.data)); };
    ws.onclose = () => { if (ws === this.ws) this.lost(); };
    clearInterval(this.pinger);
    this.pinger = setInterval(() => {
      if (Date.now() - this.alive > 9000) return this.lost();   // Wi-Fi gone: the browser may take minutes to notice
      if (greeted) this.ping();
    }, 3000);
    // Only a page from the board itself can read the token; the board ignores a socket that does not start with it.
    // Both connections start at once: each needs its own TLS handshake.
    try { [token] = await Promise.all([token ?? this.token(), opened]); }
    catch { if (ws === this.ws) this.lost(); return; }
    if (ws !== this.ws) return;
    ws.send('hello ' + token);
    greeted = true;
  }
  async token() {
    const r = await fetch(this.url.replace(/^ws/, 'http').replace(/ws$/, 'api/token'), { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    if (!r.ok) throw new Error('no token');
    return r.text();
  }
  ping() {
    if (this.ws?.readyState !== 1 || (this.pingAt && performance.now() - this.pingAt < 2900)) return;   // one at a time, so that a time belongs to its answer
    this.pingAt = performance.now();
    this.ws.send('ping');
  }
  // How long the board, and the pedal behind it, take to answer: the last 20 of each, in ms.
  async measure() {
    if (this.link === 'offline' || this.link === 'connecting') return;
    this.ping();
    if (this.link !== 'ready' || this.busy || this.measuring) return;
    this.measuring = true;
    try { await this.serial(async () => { const t = performance.now(); await this.readSettings(); this.took('pedal', performance.now() - t); }); }
    catch { /* shown by the link state */ }
    finally { this.measuring = false; }
  }
  took(what, ms) { const l = this.times[what]; l.push(ms); if (l.length > 20) l.shift(); this.emit('times'); }
  lost() {
    clearInterval(this.pinger);
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch { /* already closed */ }
    this.dropWaiters('The connection to the board was lost');
    this.setLink('offline');
    if (!this.closed) this.retry = setTimeout(() => this.open(), 1500);
  }
  close() { this.closed = true; this.lost(); clearTimeout(this.retry); clearTimeout(this.reread); clearTimeout(this.pump); this.pump = 0; }
  setLink(l) { if (l !== this.link) { this.link = l; this.emit('link'); } }

  onText(text) {
    const m = JSON.parse(text);
    if (m.t === 'pong') { if (this.pingAt) { const ms = performance.now() - this.pingAt; this.pingAt = 0; this.took('board', ms); } }
    else if (m.t === 'blocked') this.fail('The board refused a message the pedal does not need: ' + m.msg);
    else if (m.t === 'busy') this.fail('The pedal is not taking messages, try again');
    else if (m.t === 'status') {
      this.unanswered = false;
      const had = this.board?.pedal && this.link !== 'offline';
      this.board = m;
      this.emit('board');
      if (!m.pedal) { this.dropWaiters('The pedal was unplugged'); this.setLink('nopedal'); }
      else if (!had) this.readAll();
    }
  }
  send(bytes) {
    if (this.ws?.readyState !== 1) throw new Error('Not connected to the board');
    if (!this.board?.pedal) throw new Error('No pedal on the board\'s USB port');
    this.ws.send(bytes);
  }
  dropWaiters(why) { for (const w of [...this.waiters]) w.reject(new Error(why)); }
  wait(match, ms, what) {
    return new Promise((resolve, reject) => {
      const done = f => x => { clearTimeout(t); this.waiters.delete(w); f(x); };
      const w = { match, resolve: done(resolve), reject: done(reject) };
      const t = setTimeout(() => w.reject(new Error(`The pedal did not answer (${what})`)), ms);
      this.waiters.add(w);
    });
  }
  async ask(bytes, match, what, ms = 1500) {
    const p = this.wait(match, ms, what);
    try { this.send(bytes); } catch (e) { this.dropOne(p, e); }
    return p;
  }
  dropOne(p, e) { for (const w of [...this.waiters].slice(-1)) w.reject(e); }
  // One exchange at a time: answers carry no request number.
  serial(fn) {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  // ---- messages from the pedal ---------------------------------------------------------------------------------------
  onBinary(b) {
    const m = b.subarray(1), fromPedal = b[0] === 1;
    if (fromPedal) for (const w of [...this.waiters]) if (w.match(m)) w.resolve(m);
    const st = m[0] & 0xF0;
    if (st === 0xB0) {
      if (m[1] === 98) { this.tuner.note = m[2]; return; }   // the needle always follows
      if (m[1] !== 99) return;
      this.tuner.needle = m[2];
      if (!this.tuner.on) this.tunerIs(true);                // only sent while the tuner is open, so it was opened earlier
      else this.emit('tuner');
    } else if (isZoom(m, 0x64, 0x20) && m.length === 15 && m[6] === 0) this.onParameter(m[7], m[8], u7(m, 9, 5));
    else if (isZoom(m, 0x64, 0x26)) { this.reloaded = true; this.readSoon(); }
    else if (isZoom(m, 0x64, 0x0B) || isZoom(m, 0x64, 0x0C)) this.tunerIs(m[5] === 0x0B);   // the footswitch, or another page
    else if (isZoom(m, 0x64, 0x09)) { this.settings = parseSettings(m); this.emit('settings'); }
    else if (!fromPedal) {   // another page did this
      if (isZoom(m, 0x28) || isZoom(m, 0x45) || st === 0xC0) { this.namesOld = true; this.readSoon(400); }
    }
  }
  onParameter(slot, param, value) {
    if (slot === 0x64) {
      if (param === 0x01) {
        // Right after this page chose an effect, news of an earlier choice can still arrive.
        if (this.isEmpty || value >= this.patch.effectSettings.length || value === this.patch.currentEffectSlot || Date.now() - this.selectAsked < 400) return;
        this.patch.currentEffectSlot = value;
        return this.emit('selected');
      }
      if (param === 0x02) { if (this.patch) this.patch.tempo = value; }
      else if (param === 0x00) { if (this.patch) this.patch.prm2PatchVolume = value; }   // a patch level the pedal stores but never plays
      else if (param === 0x0F && this.settings) this.settings.autoSave = value;
      else return;
      this.emit(param === 0x0F ? 'settings' : 'patch');
      return;
    }
    if (slot === 0x5F) return this.readSoon();
    const es = this.patch?.effectSettings[slot];
    if (!es || param === 1) return this.readSoon();          // another effect in the slot: its values are new too
    if (this.pending.has(`${slot}/${param}`)) return;        // our own newer value is on its way
    if (param === 0) es.enabled = !!value;
    else if (param - 2 < es.parameters.length) es.parameters[param - 2] = value;
    this.emit('patch');
  }
  readSoon(ms = 120) { clearTimeout(this.reread); this.reread = setTimeout(() => { if (!this.busy) this.refresh().catch(e => this.fail(e)); }, ms); }

  // ---- reading ---------------------------------------------------------------------------------------------------------
  async readAll() {
    this.setLink('reading');
    try {
      await sleep(150);          // the pedal has just been switched to editor mode
      await this.serial(async () => { await this.readNames(); await this.readSettings(); });
      await this.refresh();
      this.error = '';
      this.setLink('ready');
    } catch (e) {
      this.error = e.message;
      this.emit('link');
      if (this.board?.pedal && this.link === 'reading') { clearTimeout(this.again); this.again = setTimeout(() => { if (this.link === 'reading') this.readAll(); }, 2000); }
    }
  }
  async readNames() {
    const m = await this.ask(zoom(0x64, 0x30), m => isZoom(m, 0x64, 0x31), 'patch names', 3000);
    if (m.length < 7 + NUM_PATCHES * 32) throw new Error('The patch name list is incomplete');
    this.names = Array.from({ length: NUM_PATCHES }, (_, i) => String.fromCharCode(...m.slice(6 + i * 32, 6 + i * 32 + 28)));
    this.namesOld = false;
    this.emit('names');
  }
  async readSettings() { await this.ask(zoom(0x64, 0x0A), m => isZoom(m, 0x64, 0x09), 'settings'); }
  async readProgram() {
    let bank = 0;
    const done = this.wait(m => { if (m[0] >>> 4 === 0xB && m[1] === 32) bank = m[2]; return m[0] >>> 4 === 0xC; }, 1500, 'current patch number');
    try { this.send(zoom(0x33)); } catch (e) { this.dropOne(done, e); }
    const program = (await done)[1];   // first: the bank number arrives while waiting
    return bank * 10 + program;
  }
  async readEdit() { return unpackPatch(await this.ask(zoom(0x64, 0x13), m => isZoom(m, 0x64, 0x12), 'current patch'), 9); }
  async readStored(n) {
    const a = patchAddress(n);
    return unpackPatch(await this.ask(zoom(0x46, 0, 0, ...a), m => isZoom(m, 0x45) && a.every((x, i) => m[7 + i] === x), `patch ${n + 1}`), 13);
  }
  adopt(bytes) {
    const p = ZoomPatch.fromPatchData(bytes);
    if (!p.effectSettings) throw new Error('The pedal sent a patch this page cannot read');
    this.patch = p;
  }
  // Everything about the current patch, inside an exchange that already holds the queue.
  async readCurrent(known) {
    if (this.namesOld) await this.readNames();
    const program = known ?? await this.readProgram();
    clearTimeout(this.reread);   // whatever asked for another read is covered by this one
    const reloaded = this.reloaded;
    this.reloaded = false;
    const bytes = await this.readEdit();
    this.stored = await this.readStored(program);
    const changed = reloaded || program !== this.program;
    this.program = program;
    this.adopt(bytes);
    this.names[program] = ZoomPatch.fromPatchData(this.stored).name.padEnd(28);
    this.emit('patch');
    if (changed) this.emit('program');
  }
  refresh() { return this.serial(() => this.readCurrent()); }

  // ---- what the page shows ------------------------------------------------------------------------------------------------
  get isEmpty() { const e = this.patch?.effectSettings; return !e || (e.length === 1 && e[0].id === 0); }
  get isErased() { return this.isEmpty && !this.dirty && cleanName(this.patch?.name ?? '') === 'Empty'; }   // nothing left to erase
  get fx() {
    if (this.isEmpty) return [];
    return this.patch.effectSettings.map((es, slot) => {
      const d = this.effects.get(es.id);
      return { slot, id: es.id, on: es.enabled, cat: catOf(es.id), known: !!d, load: d?.load ?? null, custom: !!d?.custom,
        name: d?.name ?? (es.id === 0 ? 'THRU' : 'Unknown ' + es.id.toString(16).padStart(8, '0')),
        params: (d?.params ?? []).map((p, i) => ({ ...p, index: i, value: es.parameters[i] ?? 0 })).filter(p => !p.hidden) };
    }).reverse();
  }
  get used() { return this.fx.reduce((a, f) => a + (f.load ?? 0), 0); }
  get tempo() { return this.patch?.tempo ?? 120; }
  get dirty() {
    if (!this.patch || !this.stored) return false;
    const s = this._storedView?.bytes === this.stored ? this._storedView : (this._storedView = { bytes: this.stored, key: Pedal.key(ZoomPatch.fromPatchData(this.stored)) });
    return s.key !== Pedal.key(this.patch);
  }
  static key(p) { return JSON.stringify([p.name, p.tempo, p.prm2PatchVolume, p.effectSettings.map(e => [e.id, !!e.enabled, Array.from(e.parameters)])]); }

  // ---- live edits ---------------------------------------------------------------------------------------------------------
  // A dragged knob makes far more values than USB needs: only the newest per control goes out, every 25 ms.
  edit(slot, param, value) {
    if (this.busy || this.link !== 'ready') return false;
    this.pending.set(`${slot}/${param}`, [slot, param, value]);
    if (!this.pump) this.pump = setTimeout(() => this.flush(), 0);
    return true;
  }
  flush() {
    this.pump = 0;
    const list = [...this.pending.values()];
    this.pending.clear();
    try { for (const [s, p, v] of list) this.send(zoom(0x64, 0x20, 0x00, s, p, ...v7(v, 5))); }
    catch (e) { return this.fail(e); }
    if (list.length) this.pump = setTimeout(() => this.flush(), 25);
  }
  setEnabled(slot, on) { if (this.edit(slot, 0, on ? 1 : 0)) { this.patch.effectSettings[slot].enabled = on; this.emit('patch'); } }
  setParam(slot, index, value) { if (this.edit(slot, index + 2, value)) this.patch.effectSettings[slot].parameters[index] = value; }
  setTempo(v) { if (this.edit(0x64, 0x02, v)) this.patch.tempo = v; }
  // The effect shown on the pedal's own screen, as a position in `fx`.
  get selected() { return this.isEmpty ? 0 : Math.max(0, this.patch.effectSettings.length - 1 - this.patch.currentEffectSlot); }
  setSelected(at) {
    const slot = this.isEmpty ? -1 : this.patch.effectSettings.length - 1 - at;
    if (slot < 0 || at < 0 || slot === this.patch.currentEffectSlot || !this.edit(0x64, 0x01, slot)) return;
    this.patch.currentEffectSlot = slot;
    this.selectAsked = Date.now();
  }
  setAutoSave(on) { if (this.edit(0x64, 0x0F, on ? 1 : 0)) this.settings.autoSave = on ? 1 : 0; }
  refreshSettings() { return this.serial(() => this.readSettings()); }
  setTuner(on) {
    try { this.send(zoom(0x64, on ? 0x0B : 0x0C)); } catch (e) { return this.fail(e); }
    this.tunerAsked = Date.now();
    this.tuner = { on, note: 12, needle: 64 };
    this.emit('tuner');
  }
  tunerIs(on) {
    // Right after this page switched the tuner, messages from before that can still arrive.
    if (on === this.tuner.on || Date.now() - this.tunerAsked < 700) return;
    this.tuner = on ? { ...this.tuner, on } : { on, note: 12, needle: 64 };
    this.emit('tunermode');
  }
  // The pedal's needle has 26 steps to each side, finer near the middle. It sends them as 6-50, 64 (in tune), 78-122.
  get cents() {
    const n = this.tuner.needle, i = NEEDLE.indexOf(n < 64 ? n : 128 - n);
    return n === 64 ? 0 : i < 0 ? null : n < 64 ? -CENTS[i] : CENTS[i];
  }

  // ---- longer operations ------------------------------------------------------------------------------------------------------
  async exclusive(fn) {
    if (this.busy) throw new Error('Still working on the last change');
    if (this.link !== 'ready') throw new Error('The pedal is not connected');
    this.busy = true;
    clearTimeout(this.reread);
    if (this.pump) { clearTimeout(this.pump); this.flush(); }
    this.emit('busy');
    try { return await this.serial(fn); }
    catch (e) { this.namesOld = true; this.readSoon(300); throw e; }   // show what the pedal really has
    finally { this.busy = false; this.emit('busy'); }
  }
  async untilEdit(test, what) {
    for (let i = 0; i < 10; i++) {
      await sleep(i ? 120 : 60);
      const bytes = await this.readEdit(), p = ZoomPatch.fromPatchData(bytes);
      if (p.effectSettings && test(p)) { this.adopt(bytes); this.emit('patch'); return; }
    }
    throw new Error(what);
  }
  // Loads a changed chain into the edit buffer and waits until the pedal reports it.
  async upload(patch, named = false) {
    const bytes = buildPatch(patch), ids = patch.effectSettings.map(e => e.id);
    this.send(zoom(0x28, ...eight2seven(bytes)));
    await this.untilEdit(p => same(p.effectSettings.map(e => e.id), ids) && (!named || cleanName(p.name) === cleanName(patch.name)), 'The pedal did not take the change');
  }
  async setEffectId(slot, id) {
    this.send(zoom(0x64, 0x20, 0x00, slot, 0x01, ...v7(id, 5)));
    await this.untilEdit(p => p.effectSettings[slot]?.id === id, `The pedal did not load ${this.effects.get(id)?.name ?? 'this effect'}. Is it installed?`);
  }
  // Changes start from a fresh read, so a knob turned on the pedal a moment ago is not lost.
  async fresh() { return ZoomPatch.fromPatchData(await this.readEdit()); }

  move(from, to) {   // positions as shown, left to right
    return this.exclusive(async () => {
      const p = await this.fresh(), n = p.effectSettings.length, slot = i => n - 1 - i;
      if (from === to || Math.min(from, to) < 0 || Math.max(from, to) >= n) return;
      for (let i = from, d = Math.sign(to - from); i !== to; i += d) p.swapEffectsInSlots(slot(i), slot(i + d));
      await this.upload(p);
    });
  }
  remove(at) {
    return this.exclusive(async () => {
      const p = await this.fresh(), n = p.effectSettings.length;
      if (at < 0 || at >= n) return;
      p.deleteEffectInSlot(n - 1 - at);
      await this.upload(p);
    });
  }
  // Why an effect cannot go in, or '' when it can. `replace` = position it would take over, or -1.
  whyNot(id, replace = -1) {
    const d = this.effects.get(id), rest = this.fx.filter((_, i) => i !== replace);
    if (replace < 0 && rest.length >= MAX_FX) return 'The chain is full (6)';
    if (id >>> 24 === 5 && rest.some(f => f.id >>> 24 === 5)) return 'Only one amp per patch';
    if (d.group && rest.some(f => this.effects.get(f.id)?.group === d.group)) return `Only one ${d.group} per chain`;
    if (rest.reduce((a, f) => a + (f.load ?? 0), 0) + d.load > DSP_LIMIT) return 'Not enough DSP room';
    return '';
  }
  add(id, at) {
    return this.exclusive(async () => {
      const p = await this.fresh(), e = p.effectSettings, empty = e.length === 1 && e[0].id === 0;
      const why = this.whyNot(id);
      if (why) throw new Error(why);
      if (empty) return this.setEffectId(0, id);
      const slot = e.length - at;
      const thru = new EffectSettings(e[0].parameters.length);
      thru.enabled = true;
      p.addEffectInSlot(slot, thru);
      await this.upload(p);
      try { await this.setEffectId(slot, id); }
      catch (err) { const q = await this.fresh(); if (q.effectSettings[slot]?.id === 0) { q.deleteEffectInSlot(slot); await this.upload(q); } throw err; }
    });
  }
  replace(at, id) {
    return this.exclusive(async () => {
      const why = this.whyNot(id, at);
      if (why) throw new Error(why);
      await this.setEffectId((await this.fresh()).effectSettings.length - 1 - at, id);
    });
  }
  select(n) {
    return this.exclusive(async () => {
      this.send(Uint8Array.from([0xB0, 0, 0]));
      this.send(Uint8Array.from([0xB0, 32, Math.floor(n / 10)]));
      this.send(Uint8Array.from([0xC0, n % 10]));
      for (let i = 0; i < 18; i++) {
        await sleep(i ? 50 : 30);
        if (await this.readProgram() !== n) continue;
        await this.readCurrent(n);
        // A patch just loaded equals the stored one. If not, the pedal was still loading it: look once more.
        if (this.dirty) { await sleep(120); await this.readCurrent(n); }
        return;
      }
      throw new Error('The pedal did not change the patch. Check that its USB MIDI channel is OMNI or 1');
    });
  }
  // Stores the edit buffer in patch n under this name, then reads it back: the pedal answers "OK" even to a bad checksum.
  save(n, name) {
    return this.exclusive(async () => {
      const p = await this.working();
      if (cleanName(p.name) !== name) p.name = Pedal.layoutName(name);
      await this.store(n, buildPatch(p));
    });
  }
  async store(n, bytes) {
    const ok = this.wait(m => isZoom(m, 0x00) && m.length === 7, 3000, 'saving');
    try { this.send(zoom(0x45, 0, 0, ...patchAddress(n), ...v7(PATCH_BYTES, 2), ...eight2seven(bytes), ...crcBytes(bytes))); }
    catch (e) { this.dropOne(ok, e); }
    const status = (await ok)[5];
    if (status) throw new Error(`The pedal refused to save (code ${status})`);
    if (!same(await this.readStored(n), bytes)) throw new Error(`Patch ${n + 1} does not match after saving. Save it again`);
    this.namesOld = true;
    if (n !== this.program) {
      this.send(Uint8Array.from([0xB0, 0, 0]));
      this.send(Uint8Array.from([0xB0, 32, Math.floor(n / 10)]));
      this.send(Uint8Array.from([0xC0, n % 10]));
    }
    await sleep(200);
    await this.readCurrent();
  }
  // The pedal's working copy can come without the patch's description text: take it from the stored patch.
  async working() {
    const p = await this.fresh();
    if (!p.descriptionEnglish) p.descriptionEnglish = ZoomPatch.fromPatchData(this.stored).descriptionEnglish;
    return p;
  }
  rename(name) {   // in the working copy, like every other edit: Save stores it
    return this.exclusive(async () => { const p = await this.working(); p.name = Pedal.layoutName(name); await this.upload(p, true); });
  }
  exportPatch() {   // the current patch as it sounds now, as the bytes of a .zptc file
    return this.exclusive(async () => {
      const p = await this.working(), bytes = buildPatch(p);
      return { name: cleanName(p.name), bytes: bytes.slice(0, new DataView(bytes.buffer).getUint32(4, true)) };
    });
  }
  importPatch(n, p) {   // p comes from readPatchFile; replaces patch n, which must be the current one, in the pedal's memory
    return this.exclusive(async () => {
      if (await this.readProgram() !== n) throw new Error('The pedal is on another patch now. Nothing was changed');
      await this.upload(p, true);
      await this.store(n, buildPatch(p));
    });
  }
  // The pedal's own ERASE PATCH: 64 1F runs the same routine as its menu (firmware 1.20, c01d6df4). It sends no answer, so
  // the patch is read back. n must be the current patch, so that nothing is erased that is not on the screen.
  erase(n) {
    return this.exclusive(async () => {
      if (await this.readProgram() !== n) throw new Error('The pedal is on another patch now. Nothing was changed');
      const blank = emptyPatch().slice(0, EMPTY_BYTES);
      this.send(zoom(0x64, 0x1F, 0, 0, Math.floor(n / 10), 0, n % 10, 0));
      this.namesOld = true;
      for (let i = 0; i < 12; i++) {
        await sleep(i ? 150 : 80);
        const now = await this.readStored(n).catch(() => null);   // it may be too busy writing to answer
        if (!now || !same(now.slice(0, EMPTY_BYTES), blank)) continue;
        await this.readCurrent();
        if (!this.isErased) { await sleep(200); await this.readCurrent(); }   // it was still loading the empty patch
        return;
      }
      throw new Error(`The pedal did not erase patch ${n + 1}`);
    });
  }
  // The screen shows two lines of 10 characters: break at a space when the first line would split a word.
  static layoutName(name) {
    const s = name.replace(/[^\x20-\x7E]/g, '').slice(0, 20);
    if (s.length <= 10 || s[10] === ' ') return s.slice(0, 10).padEnd(10) + s.slice(10).trimStart();
    const cut = s.lastIndexOf(' ', 9);
    return cut > 0 && s.length - cut - 1 <= 10 ? s.slice(0, cut).padEnd(10) + s.slice(cut + 1) : s;
  }
}
