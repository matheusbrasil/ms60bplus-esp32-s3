// node --test test/     Drives web/pedal.js against the simulated pedal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from './sim.mjs';
import { Pedal, cleanName, readPatchFile, buildPatch, emptyPatch } from '../web/pedal.js';
import { ZoomPatch } from '../web/lib/ZoomPatch.js';

const until = async (f, what) => { for (let i = 0; i < 300; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); } assert.fail('timeout: ' + what); };
const ids = p => p.fx.map(f => f.id);
const simIds = sim => { const l = sim.pedal.edit.effectSettings.map(e => e.id).reverse(); return String(l) === "0" ? [] : l; };   // one effect with id 0 = empty
const sent = [];
async function setup(t) {
  const sim = await start(), errors = [];
  const page = () => { const p = new Pedal(sim.effects, `ws://127.0.0.1:${sim.port}/ws`); p.on((w, d) => { if (w === 'error') errors.push(d); }); p.open(); return p; };
  const p = page(), more = [];
  t.after(() => { sent.push(...sim.sent); p.close(); more.forEach(q => q.close()); sim.stop(); });
  await until(() => p.link === 'ready', 'ready');
  return { sim, p, errors, another: () => { const q = page(); more.push(q); return q; } };
}
const small = (sim, n = 3) => sim.pedal.stored.findIndex(d => ZoomPatch.fromPatchData(d).effectSettings.length === n);

test('reads names, program, chain and settings', async t => {
  const { sim, p, errors } = await setup(t);
  assert.equal(p.program, 5);
  assert.equal(p.names.length, 100);
  assert.deepEqual(ids(p), simIds(sim));
  assert.equal(p.settings.outputVolume, 96);
  assert.equal(p.dirty, false);
  assert.deepEqual(errors, []);
});
test('on/off, knobs, level and tempo reach the pedal; a fast drag ends on the last value', async t => {
  const { sim, p } = await setup(t);
  const f = p.fx[0], e = () => sim.pedal.edit.effectSettings[f.slot];
  p.setEnabled(f.slot, !f.on);
  const before = sim.sent.length;
  for (let v = 0; v <= 10; v++) p.setParam(f.slot, 0, v);
  p.setTempo(133);
  await until(() => e().parameters[0] === 10 && sim.pedal.edit.tempo === 133, 'edits');
  assert.equal(e().enabled, !f.on);
  assert.ok(sim.sent.length - before <= 5, 'coalesced');
  assert.equal(p.dirty, true);
  await p.refresh();
  assert.equal(p.tempo, 133);
  assert.equal(p.dirty, true);
});
test('every patch can be selected and is read as the pedal has it', async t => {
  const { sim, p } = await setup(t);
  for (const n of [0, 9, 10, 57, 99]) { await p.select(n); assert.equal(sim.pedal.program, n); assert.equal(p.program, n); assert.deepEqual(ids(p), simIds(sim)); assert.equal(p.dirty, false); }
});
test('moves in both directions keep every effect with its own values', async t => {
  const { sim, p } = await setup(t);
  await p.select(small(sim, 4));
  const key = () => p.fx.map(f => JSON.stringify([f.id, f.on, f.params.map(q => q.value)])), k = key();
  await p.move(0, 3);
  assert.deepEqual(key(), [k[1], k[2], k[3], k[0]]);
  await p.move(3, 1);
  assert.deepEqual(key(), [k[1], k[0], k[2], k[3]]);
  assert.deepEqual(ids(p), simIds(sim));
});
test('add at each position, replace, remove down to empty, add to empty', async t => {
  const { sim, p } = await setup(t), comp = 0x01000010, limiter = [...sim.effects.keys()].find(k => k >>> 24 === 1 && k !== comp);
  await p.select(small(sim, 3));
  for (let at = 0; at <= 3; at++) {
    const before = ids(p);
    await p.add(comp, at);
    assert.deepEqual(ids(p), before.toSpliced(at, 0, comp));
    assert.equal(p.fx[at].params[0].value, sim.effects.get(comp).params[0].def);
    await p.replace(at, limiter);
    assert.equal(p.fx[at].id, limiter);
    await p.remove(at);
    assert.deepEqual(ids(p), before);
  }
  while (p.fx.length) await p.remove(p.fx.length - 1);
  assert.ok(p.isEmpty);
  await p.add(comp, 0);
  assert.deepEqual(ids(p), [comp]);
  assert.deepEqual(simIds(sim), [comp]);
});
test('an effect that is not installed leaves the chain as it was', async t => {
  const { sim, p } = await setup(t);
  await p.select(small(sim, 3));
  const before = ids(p), id = 0x0900a002, d = sim.effects.get(id);
  p.effects = new Map(sim.effects);
  sim.effects.delete(id);
  await assert.rejects(p.add(id, 1), /Is it installed/);
  assert.ok(d);
  assert.deepEqual(simIds(sim), before);
});
test('limits: DSP room, one amp, one CUSTOMIR, six effects', async t => {
  const { sim, p } = await setup(t);
  await p.select(small(sim, 1));
  while (p.fx.length > 0) await p.remove(0);
  await p.add(0x0900a002, 0);
  assert.match(p.whyNot(0x0900a003), /Only one CUSTOMIR/);
  assert.equal(p.whyNot(0x0900a003, 0), '');
  const amps = [...sim.effects.keys()].filter(k => k >>> 24 === 5);
  await p.add(amps[0], 1);
  assert.match(p.whyNot(amps[1]), /one amp/);
  await assert.rejects(p.add(amps[1], 2), /one amp/);
  for (let i = 0; i < 4 && p.fx.length < 6; i++) if (!p.whyNot(0x01000010)) await p.add(0x01000010, p.fx.length);
  if (p.fx.length === 6) assert.match(p.whyNot(0x01000010), /full/); else assert.match(p.whyNot(0x01000010), /DSP/);
});
test('save stores, renames and verifies; a save that goes wrong is reported', async t => {
  const { sim, p } = await setup(t), n = p.program;
  p.setTempo(61);
  await p.save(n, 'FINGER WARM');
  const s = () => ZoomPatch.fromPatchData(sim.pedal.stored[n]);
  assert.equal(cleanName(s().name), 'FINGER WARM');
  assert.equal(s().tempo, 61);
  assert.equal(cleanName(p.names[n]), 'FINGER WARM');
  assert.equal(p.dirty, false);
  p.setTempo(62);
  sim.pedal.corruptNextStore = true;
  await assert.rejects(p.save(n, 'FINGER WARM'), /does not match/);
  assert.equal(s().tempo, 61);
});
test('knobs and footswitches on the pedal show up on the page', async t => {
  const { sim, p } = await setup(t), f = p.fx[0];
  sim.pedal.turnKnob(f.slot, 2, 3);
  await until(() => p.patch.effectSettings[f.slot].parameters[0] === 3, 'knob');
  sim.pedal.footswitch(42);
  await until(() => p.program === 42, 'footswitch');
  assert.deepEqual(ids(p), simIds(sim));
});
test('two pages stay in step', async t => {
  const { p, another } = await setup(t), q = another();
  await until(() => q.link === 'ready', 'second page');
  const f = p.fx[0];
  p.setParam(f.slot, 0, 2);
  await until(() => q.patch.effectSettings[f.slot].parameters[0] === 2, 'echo');
  await p.select(33);
  await until(() => q.program === 33 && !q.busy, 'program');
});
test('tuner: a real recording (G D A E, switched by footswitch) is followed', async t => {
  const { sim, p } = await setup(t), modes = [], notes = [];
  p.on(w => { if (w === 'tunermode') modes.push(p.tuner.on); if (w === 'tuner' && notes.at(-1) !== p.tuner.note) notes.push(p.tuner.note); if (w === 'tuner') assert.notEqual(p.cents, null); });
  for (const l of fs.readFileSync(new URL('tuner_recorded.txt', import.meta.url), 'utf8').trim().split('\n')) sim.pedal.out(Uint8Array.from(l.split(' ').map(x => parseInt(x, 16))));
  await until(() => modes.length === 2, 'on and off');
  assert.deepEqual(modes, [true, false]);
  assert.deepEqual(notes.filter(n => n !== 12), [10, 5, 0, 7, 0, 7]);
});
test('tuner: needle values are the pedal\'s cents, and a late message does not reopen it', async t => {
  const { sim, p } = await setup(t);
  for (const [n, c] of [[64, 0], [78, 1], [50, -1], [6, -45], [122, 45], [88, 11], [90, 13]]) { p.tuner.needle = n; assert.equal(p.cents, c); }
  p.setTuner(true);
  await until(() => p.tuner.note === 7, 'note');
  p.setTuner(false);
  sim.pedal.out(Uint8Array.from([0xB0, 99, 80]));
  await new Promise(r => setTimeout(r, 200));
  assert.equal(p.tuner.on, false);
});
test('the effect being edited is the one on the pedal, whichever side chooses it', async t => {
  const { sim, p } = await setup(t);
  await p.select(sim.pedal.stored.findIndex(d => ZoomPatch.fromPatchData(d).effectSettings.length >= 3));
  const n = p.fx.length;
  p.setSelected(n - 1);
  p.setSelected(0);
  await until(() => sim.pedal.edit.currentEffectSlot === n - 1, 'chosen on the page');
  assert.equal(p.selected, 0);
  await new Promise(r => setTimeout(r, 450));
  sim.pedal.turnKnob(0x64, 1, 0);
  await until(() => p.selected === n - 1, 'chosen on the pedal');
  sim.pedal.turnKnob(0x64, 1, 5);
  await p.refresh();
  assert.ok(p.selected >= 0 && p.selected < n);
  assert.equal(p.dirty, false);
});
test('a renamed patch is only stored by Save', async t => {
  const { sim, p } = await setup(t), n = p.program, before = sim.pedal.stored[n];
  await p.rename('NEW BASS NAME');
  assert.equal(cleanName(p.patch.name), 'NEW BASS NAME');
  assert.equal(p.dirty, true);
  assert.equal(sim.pedal.stored[n], before);
  await p.save(n, cleanName(p.patch.name));
  assert.equal(cleanName(ZoomPatch.fromPatchData(sim.pedal.stored[n]).name), 'NEW BASS NAME');
  assert.equal(p.dirty, false);
});
test('every patch goes out as a .zptc file and comes back the same', async t => {
  const { sim, p } = await setup(t);
  await p.select(20);
  p.setTempo(77);
  const { bytes } = await p.exportPatch(), length = d => new DataView(d.buffer, d.byteOffset).getUint32(4, true);
  assert.equal(bytes.length, length(bytes));
  await p.select(30);
  await p.importPatch(30, readPatchFile(bytes, p.effects));
  assert.deepEqual(sim.pedal.stored[30].slice(0, bytes.length), bytes);
  assert.equal(p.tempo, 77);
  assert.equal(p.dirty, false);
  assert.equal(p.names[30].trim(), ZoomPatch.fromPatchData(bytes).name.trim());
  sim.pedal.footswitch(31);
  const kept = sim.pedal.stored[31];
  await until(() => p.program === 31, 'patch 32');
  await assert.rejects(p.importPatch(30, readPatchFile(bytes, p.effects)), /another patch/);
  assert.equal(sim.pedal.stored[31], kept);
  for (const d of sim.pedal.stored) { const q = readPatchFile(d, p.effects); assert.deepEqual(buildPatch(q).slice(0, length(d)), Uint8Array.from(d.slice(0, length(d)))); }
});
test('erasing leaves exactly what the pedal itself calls an empty patch, and only there', async t => {
  const { sim, p, errors } = await setup(t), own = Uint8Array.from(sim.pedal.stored[96].slice(0, 168)), before = sim.pedal.stored.map(d => Uint8Array.from(d));
  assert.deepEqual(emptyPatch().slice(0, 168), own);                       // a patch that was never used
  assert.ok(emptyPatch().slice(168).every(x => !x));
  assert.deepEqual(buildPatch(ZoomPatch.fromPatchData(emptyPatch())), emptyPatch());
  await p.select(30);
  assert.equal(p.isErased, false);
  p.setTempo(77);                                                         // unsaved changes go too
  const from = sim.sent.length;
  await p.erase(30);
  assert.deepEqual(sim.sent.slice(from).filter(m => /^f052006e(641f|641e|28|45)/.test(m)), ['f052006e641f000003000000f7']);
  assert.deepEqual(Uint8Array.from(sim.pedal.stored[30].slice(0, 168)), own);
  assert.deepEqual([p.isErased, p.dirty, p.fx.length, p.tempo, cleanName(p.names[30])], [true, false, 0, 120, 'Empty']);
  sim.pedal.stored.forEach((d, i) => { if (i !== 30) assert.deepEqual(Uint8Array.from(d), before[i]); });
  await p.add([...p.effects.keys()].find(id => !p.whyNot(id)), 0);         // and it can be used again
  assert.equal(p.fx.length, 1);
  sim.pedal.footswitch(31);
  await until(() => p.program === 31, 'patch 32');
  await assert.rejects(p.erase(30), /another patch/);
  sim.pedal.ignoreErase = true;
  await assert.rejects(p.erase(31), /did not erase patch 32/);
  assert.deepEqual(Uint8Array.from(sim.pedal.stored[31]), before[31]);
  assert.deepEqual(errors, []);
});
test('files that the pedal cannot play are refused', async t => {
  const { sim, p } = await setup(t), good = sim.pedal.stored[20], no = (change, why) => { const d = Uint8Array.from(good); const x = change(d) ?? d; assert.throws(() => readPatchFile(x, p.effects), why); };
  no(() => new Uint8Array(0), /not a \.zptc/);
  no(() => new TextEncoder().encode('F0 52 00 6E'.repeat(20)), /not a \.zptc/);
  no(d => d.slice(0, 100), /damaged/);
  no(d => { d[12] = 7; }, /damaged/);
  no(d => { d[18] = 4; }, /another pedal/);
  no(d => { d[37] ^= 1; }, /damaged/);
  const fewer = new Map(p.effects); fewer.delete(ZoomPatch.fromPatchData(good).effectSettings[0].id);
  assert.throws(() => readPatchFile(good, fewer), /does not know/);
});
test('a patch change takes one read of everything, and nothing more afterwards', async t => {
  const { sim, p } = await setup(t), from = sim.sent.length;
  await p.select(30);
  assert.equal(p.program, 30);
  assert.equal(p.dirty, false);
  await new Promise(r => setTimeout(r, 400));
  assert.deepEqual(sim.sent.slice(from).map(m => m.startsWith('f0') ? m.slice(8, 12) : m), ['b00000', 'b02003', 'c000', '33f7', '6413', '4600']);
});
test('a patch that the pedal is still loading is read again', async t => {
  const { sim, p } = await setup(t), real = sim.pedal.footswitch.bind(sim.pedal);
  sim.pedal.footswitch = n => { const old = sim.pedal.edit; real(n); const now = sim.pedal.edit; sim.pedal.edit = old; setTimeout(() => { sim.pedal.edit = now; }, 60); };
  await p.select(30);
  assert.deepEqual(ids(p), simIds(sim));
  assert.equal(p.dirty, false);
});
test('while the board is away no more than one socket is tried, and it is found again', async t => {
  const Real = globalThis.WebSocket; let made = 0;
  globalThis.WebSocket = class extends Real { constructor(...a) { super(...a); made++; } };
  t.after(() => { globalThis.WebSocket = Real; });
  const { sim, p } = await setup(t), port = sim.port;
  assert.equal(made, 1);
  sim.stop();
  await until(() => p.link === 'offline', 'offline');
  await new Promise(r => setTimeout(r, 5200));     // three tries
  assert.equal(made, 2);
  const again = await start(port);
  t.after(() => again.stop());
  await until(() => p.link === 'ready', 'ready again');
  assert.equal(made, 3);
});
test('response times of the board and the pedal are measured', async t => {
  const { p } = await setup(t);
  for (let i = 0; i < 3; i++) { await p.measure(); await new Promise(r => setTimeout(r, 30)); }
  assert.equal(p.times.board.length, 3);
  assert.equal(p.times.pedal.length, 3);
  assert.ok([...p.times.board, ...p.times.pedal].every(x => x > 0 && x < 500));
});
test('saving keeps the description when the working copy came without it', async t => {
  const { sim, p } = await setup(t), text = d => ZoomPatch.fromPatchData(d).descriptionEnglish;
  const n = sim.pedal.stored.findIndex(d => text(d).length > 10);
  assert.ok(n >= 0, 'a patch with a description');
  await p.select(n);
  const before = sim.pedal.stored[n], blank = Uint8Array.from(before), at = Buffer.from(before).indexOf(text(before));
  blank.fill(0, at, at + text(before).length);
  sim.pedal.edit = ZoomPatch.fromPatchData(blank);
  await p.refresh();
  p.setTempo(55);
  await until(() => sim.pedal.edit.tempo === 55, 'tempo');
  await p.save(n, p.names[n].replace(/\s+/g, ' ').trim());
  assert.equal(text(sim.pedal.stored[n]), text(before));
  assert.equal(ZoomPatch.fromPatchData(sim.pedal.stored[n]).tempo, 55);
});
test('unplugging fails the running request and plugging in reads everything again', async t => {
  const { sim, p } = await setup(t);
  sim.plug(false);
  await until(() => p.link === 'nopedal', 'nopedal');
  await assert.rejects(p.select(3), /not connected/);
  sim.pedal.footswitch(12);
  sim.plug(true);
  await until(() => p.link === 'ready' && p.program === 12, 'back');
});
test('names break at a space on the 10-character screen lines', () => {
  assert.equal(Pedal.layoutName('FINGER WARM'), 'FINGER    WARM');
  assert.equal(Pedal.layoutName('SHORT'), 'SHORT     ');
  assert.equal(Pedal.layoutName('ABCDEFGHIJ KLM'), 'ABCDEFGHIJKLM');
  assert.equal(cleanName(Pedal.layoutName('CLEAN DRIVE')), 'CLEAN DRIVE');
});
test.after(() => fs.writeFileSync(new URL('sent_messages.txt', import.meta.url), [...new Set(sent)].join('\n') + '\n'));
