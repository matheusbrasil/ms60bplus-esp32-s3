// The page. All pedal knowledge lives in pedal.js; this file draws it and turns touches into calls.
import { Pedal, MAX_FX, NUM_PATCHES, DSP_LIMIT, catOf, cleanName, readPatchFile } from './pedal.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const CAT = { DYN: 'dyn', FILTER: 'flt', DRIVE: 'drv', PREAMP: 'amp', AMP: 'amp', MOD: 'mod', PITCH: 'mod', SYNTH: 'flt', SFX: 'sfx', DELAY: 'dly', REVERB: 'rev' };
const col = c => `var(--c-${CAT[c] ?? 'sfx'})`;
const pad = n => String(n).padStart(3, '0');
const ico = n => `<svg class="i"><use href="#i-${n}"/></svg>`;
const dots = (n, cur) => n > 1 ? Array.from({ length: n }, (_, i) => `<i class="${i === cur ? 'on' : ''}"></i>`).join('') : '';
// The effect's picture from the pedal's own screen, or a plain pedal for effects that have none.
const picture = (id, name) => { const p = effects.get(id)?.pic; return `<div class="pic">${p ? `<i style="-webkit-mask-position:${p};mask-position:${p}"></i>` : `<u><b>${esc(name)}</b></u>`}</div>`; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const effects = new Map(Object.entries(await (await fetch('effects.json')).json()).map(([k, v]) => [parseInt(k, 16), v]));
const byCat = new Map();
for (const [id, d] of effects) { const c = catOf(id); if (!byCat.has(c)) byCat.set(c, []); byCat.get(c).push({ id, ...d }); }

const pedal = window.pedal = new Pedal(effects, `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
let screen = 'play', sel = 0, knobPage = 0, pickCat = byCat.keys().next().value, fxPage = 0, bank = 0, replacing = false;
let demoOrder = null;   // chain order while a tile is being dragged

function toast(t, err) {
  const e = $('toast');
  e.textContent = t;
  e.className = 'toast on' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => e.classList.remove('on'), err ? 4500 : 1500);
}
const attempt = p => p.catch(e => toast(e.message, true));

// ---- dialog ----------------------------------------------------------------------------------------------------------
function ask({ title, text, yes, input, danger }) {
  return new Promise(done => {
    $('dlgh').textContent = title; $('dlgp').textContent = text; $('dlgyes').textContent = yes; $('dlgyes').classList.toggle('danger', !!danger);
    $('dlgi').hidden = input === undefined; $('dlgi').value = input ?? '';
    $('dlg').classList.add('on');
    $('dlg').classList.toggle('typing', input !== undefined);
    const close = v => { $('dlg').classList.remove('on'); $('dlg').firstChild.onsubmit = $('dlgno').onclick = null; $('dlgi').blur(); done(v); };
    $('dlg').firstChild.onsubmit = e => { e.preventDefault(); close(input === undefined ? true : $('dlgi').value.trim()); };
    $('dlgno').onclick = () => close(null);
  });
}

// ---- drawing ---------------------------------------------------------------------------------------------------------
// Fills an area, touching only the parts that differ from what it shows: a tap on the others is never lost. `parts` is a
// list with one element each, or one string for an area drawn as a whole. Returns whether anything changed.
const shown = new Map();
function put(id, parts) {
  const el = $(id), old = shown.get(id);
  shown.set(id, parts);
  if (typeof parts === 'string') { if (old === parts) return false; el.innerHTML = parts; return true; }
  if (!Array.isArray(old) || old.length !== parts.length || el.children.length !== parts.length) { el.innerHTML = parts.join(''); return true; }
  let changed = false;
  parts.forEach((p, i) => { if (p !== old[i]) { el.children[i].outerHTML = p; changed = true; } });
  return changed;
}
function fitNames(q, min) {
  document.querySelectorAll(q).forEach(el => {
    el.style.fontSize = '';
    let f = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > el.clientWidth + 0.5 && f > min) { f -= 0.5; el.style.fontSize = f + 'px'; }
  });
}
const patchName = i => cleanName(pedal.names[i] ?? '') || 'Empty name';
const wrap = i => (i + NUM_PATCHES) % NUM_PATCHES;
let going = null;   // the patch just asked for: its name shows at once, its effects when the pedal has it
function drawPlay() {
  const fx = demoOrder ?? pedal.fx, n = fx.length, auto = pedal.settings?.autoSave;
  const program = going ?? pedal.program;
  $('pnum').textContent = pad(program + 1);
  $('pname').textContent = going === null ? cleanName(pedal.patch?.name ?? '') : patchName(going);
  $('bpmchip').textContent = pedal.tempo;
  $('dirty').hidden = going !== null || (!auto && !pedal.dirty);
  $('dirty').textContent = auto ? 'AUTO SAVE ON' : 'EDITED · SAVE';
  $('prevn').textContent = patchName(wrap(program - 1));
  $('nextn').textContent = patchName(wrap(program + 1));
  const cols = Math.max(4, Math.min(MAX_FX, n + (n < MAX_FX ? 1 : 0))), t = $('tiles');
  t.style.gridTemplateColumns = `repeat(${cols},1fr)`;
  t.style.setProperty('--nmfs', cols >= 6 ? '13.5px' : cols === 5 ? '15px' : '17px');
  if (put('tiles', !n ? [`<div class="tile empty none" data-add>${ico('add')} Empty patch · tap to add an effect</div>`] :
    [...fx.map((f, i) => `<div class="tile ${f.on ? 'on' : 'off'}" style="--cat:${col(f.cat)}" data-i="${i}">
      <div class="pos">${i + 1}</div><div class="cat">${f.cat}</div><div class="nm">${esc(f.name)}</div>${picture(f.id, f.name)}
      <div class="bot"><button class="ed" data-ed="${i}" aria-label="Edit ${esc(f.name)}">${ico('pen')}</button><div class="led"></div></div></div>`),
    ...(n < MAX_FX ? [`<div class="tile empty" data-add>${ico('add')}</div>`] : [])])) fitNames('#tiles .nm', 10);
}
function drawEdit() {
  const fx = pedal.fx, n = fx.length;
  sel = clamp(sel, 0, Math.max(0, n - 1));
  if (put('chain', ['<div class="io">IN</div>', ...fx.map((f, i) => `<div class="slot ${f.on ? '' : 'off'} ${i === sel ? 'sel' : ''}" style="--cat:${col(f.cat)}" data-i="${i}"><div class="cat">${f.cat}</div><div class="nm">${esc(f.name)}</div></div>`),
    ...(n < MAX_FX ? [`<div class="slot add" data-add>${ico('add')}</div>`] : []), '<div class="io">OUT</div>'])) fitNames('#chain .nm', 8.5);
  $('editnum').textContent = pad(pedal.program + 1);
  $('editname').textContent = cleanName(pedal.patch?.name ?? '');
  for (const id of ['rename', 'import', 'export']) $(id).disabled = pedal.busy;
  $('erase').disabled = pedal.busy || pedal.isErased;
  const u = Math.ceil(pedal.used);
  $('dspbar').style.width = Math.min(100, u / DSP_LIMIT * 100) + '%';
  $('dspv').textContent = `${u}/${DSP_LIMIT}`;
  $('byp').textContent = fx[sel]?.on === false ? 'Enable' : 'Bypass';
  for (const id of ['byp', 'repl', 'del']) $(id).disabled = !n || pedal.busy;
  $('mvl').disabled = !n || sel === 0 || pedal.busy;
  $('mvr').disabled = !n || sel === n - 1 || pedal.busy;
  $('save').disabled = pedal.busy;
  if (drag?.mode === 'knob') return;     // the dragged knob draws itself
  const message = t => { put('knobs', `<div style="grid-column:1/-1;text-align:center;color:var(--dim)">${t}</div>`); };
  if (!n) return message('No effects. Tap the add slot to add one.');
  const f = fx[sel];
  if (!f.known) return message('This page does not know this effect, so it cannot show its knobs.');
  if (!f.params.length) return message('This effect has no knobs.');
  const pages = Math.ceil(f.params.length / 5);
  knobPage = Math.min(knobPage, pages - 1);
  put('knobs', [...f.params.slice(knobPage * 5, knobPage * 5 + 5).map((p, k) => knob(p, knobPage * 5 + k, f.cat)), `<div class="pages">${dots(pages, knobPage)}</div>`]);
}
const label = (p, v) => String(p.labels?.[v] ?? v).trim();
function knob(p, k, cat) {
  const r = 28, ang = x => -135 + 270 * (p.max ? clamp(x, 0, p.max) / p.max : 0), a = ang(p.value), a0 = p.centre == null ? -135 : ang(p.centre);
  const rad = d => (d - 90) * Math.PI / 180, pt = d => [35 + r * Math.cos(rad(d)), 35 + r * Math.sin(rad(d))];
  const lo = Math.min(a0, a), hi = Math.max(a0, a), [x0, y0] = pt(lo), [x1, y1] = pt(hi);
  return `<div class="knob" data-k="${k}"><svg viewBox="0 0 70 70">
   <circle cx="35" cy="35" r="${r}" fill="none" stroke="var(--panel2)" stroke-width="6" stroke-dasharray="132 44" transform="rotate(135 35 35)" stroke-linecap="round"/>
   ${hi - lo > 0.5 ? `<path d="M${x0} ${y0}A${r} ${r} 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1} ${y1}" fill="none" stroke="${col(cat)}" stroke-width="6" stroke-linecap="round"/>` : ''}
   <circle cx="35" cy="35" r="18" fill="var(--panel2)"/><line x1="35" y1="35" x2="${35 + 16 * Math.cos(rad(a))}" y2="${35 + 16 * Math.sin(rad(a))}" stroke="var(--text)" stroke-width="3" stroke-linecap="round"/>
  </svg><div class="v">${esc(label(p, p.value))}</div><div class="n">${esc(p.name)}</div></div>`;
}
function drawPick() {
  const n = pedal.fx.length;
  if (replacing && !n) replacing = false;
  put('cats', [...byCat.keys()].map(c => `<button class="${c === pickCat ? 'on' : ''}" style="--cat:${col(c)};height:${Math.min(32, Math.floor(280 / byCat.size) - 2)}px" data-c="${c}">${c}</button>`));
  const list = byCat.get(pickCat), pages = Math.ceil(list.length / 9), at = replacing ? sel : -1;
  fxPage = Math.min(fxPage, pages - 1);
  $('room').textContent = Math.floor(DSP_LIMIT - pedal.used + (replacing ? pedal.fx[sel]?.load ?? 0 : 0));
  $('pickfor').textContent = replacing ? `Replace ${pedal.fx[sel].name}` : n ? `Add after ${pedal.fx[clamp(sel, 0, n - 1)].name}` : 'Add the first effect';
  const pg = list.slice(fxPage * 9, fxPage * 9 + 9);
  while (pg.length < 9) pg.push(null);
  if (put('fxgrid', pg.map(d => {
    if (!d) return '<div class="fx blank"></div>';
    const why = pedal.whyNot(d.id, at);
    return `<div class="fx ${why ? 'no' : ''}" data-why="${esc(why)}" data-fx="${d.id}" style="--cat:${col(pickCat)}">${picture(d.id, d.name)}<div class="tx"><div class="nm">${esc(d.name)}</div><div class="d">${esc(d.params.filter(p => !p.hidden).map(p => p.name).join(' · '))}</div></div><div class="ld">${Math.ceil(d.load)}</div>${d.custom ? '<span class="tag">CUSTOM</span>' : ''}</div>`;
  }))) fitNames('#fxgrid .nm', 10);
  put('fxpages', dots(pages, fxPage));
}
function drawPatches() {
  put('banks', Array.from({ length: 5 }, (_, b) => `<button class="${b === bank ? 'on' : ''}" data-b="${b}">${pad(b * 20 + 1)}–${pad(b * 20 + 20)}</button>`));
  put('pgrid', Array.from({ length: 20 }, (_, j) => bank * 20 + j).map(i =>
    `<div class="pc ${i === (going ?? pedal.program) ? 'cur' : ''}" data-p="${i}"><div class="n">${pad(i + 1)}</div><div class="t">${esc(patchName(i))}</div></div>`));
}
const stepper = (id, note) => `<div class="step"><button data-st="${id}" data-d="-1" aria-label="Less">${ico('minus')}</button><span class="note">${note}</span><button data-st="${id}" data-d="1" aria-label="More">${ico('plus')}</button></div>`;
function drawPedal() {
  const s = pedal.settings ?? {}, or = v => v ?? '–';
  put('sgrid', [`<div class="card"><div class="top"><span class="k">OUTPUT VOLUME</span><span class="val">${or(s.outputVolume)}</span></div>
    <div class="note">The pedal has no command to set this one. Turn it in the pedal's MENU.</div></div>`,
  `<div class="card"><div class="top"><span class="k">BPM</span><span class="val">${pedal.tempo}</span></div>${stepper('tempo', 'Hold to change fast')}</div>`,
  `<div class="card"><div class="top"><span class="k">AUTO SAVE</span></div>
    <div class="row"><span class="note ${s.autoSave ? 'w' : ''}">${s.autoSave ? 'Every change here is stored in the patch at once' : 'Changes are only stored when you tap Save'}</span><button class="tog ${s.autoSave ? 'on' : ''}" id="auto" aria-label="Auto save"></button></div></div>`,
  `<div class="card"><span class="k">TUNER</span><div class="row"><span class="note">Shows the pedal's own tuner here</span><button class="btn" data-go="tuner">Open</button></div></div>`]);
}
const NOTES = ['A', 'A#', 'B', 'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#'];
function drawTuner() {
  const { on, note } = pedal.tuner, name = on && NOTES[note], c = pedal.cents ?? 0, near = name && Math.abs(c) <= 2;
  $('tnote').textContent = name || '–';
  $('tnote').classList.toggle('near', !!near);
  $('tneedle').style.left = 50 + c / 45 * 50 + '%';
  $('tneedle').style.opacity = name ? 1 : 0;
  $('tcents').textContent = !on ? 'Tuner is off' : !name ? 'Play a string' : `${c > 0 ? '+' : ''}${c} cents · ${near ? 'in tune' : c < 0 ? 'flat' : 'sharp'}`;
}
// What the phone gives the page, to explain a screenshot with bars in it.
function screenFacts() {
  const mode = ['fullscreen', 'standalone', 'minimal-ui', 'browser'].find(m => matchMedia(`(display-mode:${m})`).matches) ?? '?';
  return `${mode}${document.fullscreenElement ? '+full' : ''} · page ${innerWidth}x${innerHeight} of ${window.screen.width}x${window.screen.height} · insets ${getComputedStyle($('insets')).padding}`;
}
function drawWifi() {
  const b = pedal.board;
  const ms = l => l.length ? `<b>${Math.round([...l].sort((x, y) => x - y)[l.length >> 1])} ms</b>` : '–';
  put('wifiinfo', !b ? '' : `Own network <b>ZoomPedal</b>: https://${esc(b.apIp)}<br>` +
    (b.staIp ? `Joined <b>${esc(b.staSsid)}</b>: https://zoompedal.local` : b.staSsid ? `Not joined to <b>${esc(b.staSsid)}</b> right now` : 'Not joined to another network') +
    `<br>Board software ${esc(b.version)} · pages open: ${b.clients}` + (b.pedal ? ` · ${esc(b.product || 'pedal')}` : '') + `<br>Response time: board ${ms(pedal.times.board)} · pedal ${ms(pedal.times.pedal)}<br>Screen: ${esc(screenFacts())}`);
  const ssid = b?.staSsid ?? '', box = $('wssid');
  if (box.dataset.board !== ssid) box.value = box.dataset.board = ssid;   // only news from the board, never over what is being typed
}
const DRAW = { play: drawPlay, edit: drawEdit, pick: drawPick, patches: drawPatches, pedal: drawPedal, tuner: drawTuner, wifi: drawWifi };
const draw = () => { if (pedal.patch || screen === 'wifi') DRAW[screen](); drawLink(); };
function drawLink() {
  const l = pedal.link, c = $('cover');
  $('conn').className = l === 'ready' ? '' : l === 'offline' ? 'bad' : 'wait';
  const text = {
    connecting: ['Connecting', 'Looking for the board.'],
    offline: ['Board not reachable', 'Check that this phone is still on the board\'s Wi-Fi and that the board has power. Trying again.'],
    nopedal: ['No pedal', pedal.board?.error ? `The board found a USB device it cannot use: ${pedal.board.error}.` : 'Switch the MS-60B+ on and connect it to the board\'s USB-OTG port.'],
    reading: ['Reading the pedal', pedal.error ? pedal.error + '. Trying again.' : 'Patch names, settings and the current patch.'],
  }[l];
  c.classList.toggle('on', !!text && screen !== 'wifi');
  if (text) { $('coverh').textContent = text[0]; $('coverp').textContent = text[1]; }
}

// The effect being edited here is also the one on the pedal's screen, whichever side chooses it.
function choose(i) { if (i !== sel) knobPage = 0; sel = i; pedal.setSelected(i); }
function follow() { if (!drag && !pedal.busy && sel !== pedal.selected) { sel = pedal.selected; knobPage = 0; } }

let beforeTuner = 'play';
function go(s) {
  if (s === screen) return;
  if (s === 'edit') follow();   // not while an effect is being added: then `sel` is its place
  if (screen === 'tuner' && pedal.tuner.on) pedal.setTuner(false);
  if (s !== 'pick') replacing = false;
  if (screen === 'tuner') beforeTuner = 'play';
  screen = s;
  document.querySelectorAll('.screen').forEach(e => e.classList.toggle('on', e.id === 's-' + s));
  document.querySelectorAll('#rail button').forEach(b => b.classList.toggle('on', b.dataset.s === s || (s === 'tuner' && b.dataset.s === 'play')));
  if (s === 'patches') bank = Math.floor(Math.max(0, pedal.program) / 20);
  if (s === 'wifi') pedal.times = { board: [], pedal: [] };
  if (s === 'pedal' && pedal.link === 'ready') attempt(pedal.refreshSettings());
  if (s === 'tuner' && pedal.link === 'ready' && !pedal.tuner.on) pedal.setTuner(true);
  draw();
}

// ---- actions ---------------------------------------------------------------------------------------------------------
async function selectPatch(n) {
  if (pedal.busy) return;
  if (pedal.dirty && !pedal.settings?.autoSave && !await ask({ title: 'Leave this patch?', text: `${patchName(pedal.program)} has changes that are not saved. They will be lost.`, yes: 'Change patch' })) return;
  sel = knobPage = 0;
  going = wrap(n);
  draw();
  await attempt(pedal.select(going));
  going = null;
  follow();
  draw();
}
async function save() {
  const free = pedal.fx.length > 0 && cleanName(pedal.patch.name) === 'Empty';   // an erased patch that is in use again
  const name = await ask({ title: `Save to patch ${pad(pedal.program + 1)}`, text: free ? 'Give this patch a name, up to 20 characters.' : `This replaces what is stored there (${patchName(pedal.program)}). Up to 20 characters.`, yes: 'Save', input: free ? '' : cleanName(pedal.patch.name) });
  if (name === null) return;
  if (!name) return toast('The patch needs a name', true);
  if (name === 'Empty' && pedal.fx.length) return toast('The pedal takes a patch called Empty for a free one. Use another name', true);
  await attempt(pedal.save(pedal.program, name).then(() => toast('Saved to ' + pad(pedal.program + 1))));
}
async function rename() {
  const name = await ask({ title: 'Rename patch', text: 'Up to 20 characters. Tap Save afterwards to keep it in the pedal.', yes: 'Rename', input: cleanName(pedal.patch.name) });
  if (name === null || name === cleanName(pedal.patch.name)) return;
  if (!name) return toast('The patch needs a name', true);
  await attempt(pedal.rename(name).then(() => toast('Renamed. Tap Save to keep it')));
}
async function exportPatch() {
  const { name, bytes } = await pedal.exportPatch();
  const file = new File([bytes], `${name.replace(/[^\w +()-]+/g, '_') || 'PATCH'}.zptc`, { type: 'application/octet-stream' });
  if (navigator.standalone && navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {});   // installed on an iPhone: no downloads there
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast('Exported ' + file.name);
}
async function importPatch(file) {
  if (file.size > 65536) throw new Error('This is not a .zptc patch file');
  const p = readPatchFile(new Uint8Array(await file.arrayBuffer()), effects), n = pedal.program, name = cleanName(p.name) || 'Empty name';
  if (!await ask({ title: `Overwrite patch ${pad(n + 1)}?`, yes: 'Overwrite',
    text: `${patchName(n)} will be replaced by ${name} in the pedal's memory at once. This cannot be undone. To keep a copy, cancel and export it first.` })) return;
  for (let i = 0; i < 40 && pedal.link !== 'ready'; i++) await new Promise(r => setTimeout(r, 200));   // a phone may drop the link while its file list is open
  await pedal.importPatch(n, p);
  follow();
  draw();
  toast(`${name} is now patch ${pad(n + 1)}`);
}
async function erase() {
  const n = pedal.program, name = patchName(n);
  if (!await ask({ title: `Erase patch ${pad(n + 1)}?`, yes: 'Erase', danger: true,
    text: `${name} and all its effects will be deleted from the pedal's memory at once, and patch ${pad(n + 1)} will be empty. This cannot be undone. To keep a copy, cancel and export it first.` })) return;
  sel = knobPage = 0;
  await attempt(pedal.erase(n).then(() => toast(`Patch ${pad(n + 1)} is now empty`)));
  follow();
  draw();
}
$('patchfile').onchange = () => { const f = $('patchfile').files[0]; if (f) attempt(importPatch(f)); };
async function pick(id) {
  const at = sel;
  if (replacing) { const p = attempt(pedal.replace(at, id)); go('edit'); await p; pedal.setSelected(sel); }
  else { sel = pedal.fx.length ? clamp(sel, 0, pedal.fx.length - 1) + 1 : 0; const p = attempt(pedal.add(id, sel)); go('edit'); await p; pedal.setSelected(sel); }
  knobPage = 0;
  draw();
}
async function move(from, to) { sel = to; await attempt(pedal.move(from, to)); pedal.setSelected(sel); }
const SET = {
  tempo: d => pedal.setTempo(clamp(pedal.tempo + d, 40, 250)),
};
async function toggleAuto() {
  const on = !pedal.settings?.autoSave;
  if (on && !await ask({ title: 'Turn AUTO SAVE on?', text: 'Every change, also by accident, is then stored in the patch at once.', yes: 'Turn on' })) return;
  pedal.setAutoSave(on);
  draw();
}
const ACT = {
  prev: () => selectPatch(pedal.program - 1), next: () => selectPatch(pedal.program + 1),
  rename, erase, export: () => attempt(exportPatch()), import: () => { $('patchfile').value = ''; $('patchfile').click(); },
  save, dirty: () => { if (!pedal.settings?.autoSave) save(); },
  byp: () => { const f = pedal.fx[sel]; if (f) pedal.setEnabled(f.slot, !f.on); },
  del: async () => { const at = sel; sel = Math.max(0, sel - 1); await attempt(pedal.remove(at)); pedal.setSelected(sel); },
  mvl: () => move(sel, sel - 1), mvr: () => move(sel, sel + 1),
  repl: () => { go('pick'); replacing = true; pickCat = byCat.has(pedal.fx[sel].cat) ? pedal.fx[sel].cat : pickCat; fxPage = 0; draw(); },
  auto: toggleAuto,
  install: () => { installer?.prompt(); installer = null; $('install').hidden = true; },
  coverfull: () => ACT.full(),
  full: async () => {
    try { document.fullscreenElement ? await document.exitFullscreen() : await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); await window.screen.orientation.lock('landscape'); }
    catch { /* desktop browsers and iPhones cannot lock the orientation */ }
  },
};
let swiped = false;
const markSwipe = () => { swiped = true; setTimeout(() => { swiped = false; }, 60); };
document.addEventListener('click', e => {
  if (swiped || e.target.closest('#dlg')) return;
  const t = e.target.closest('[data-s],[data-go],[data-ed],[data-add],[data-c],[data-fx],[data-p],[data-b],[data-i],button[id]');
  if (!t || t.disabled) return;
  const d = t.dataset;
  if (d.s || d.go) return go(d.s || d.go);
  if (ACT[t.id]) return ACT[t.id]();
  if (d.ed !== undefined) { choose(+d.ed); knobPage = 0; return go('edit'); }
  if ('add' in d) { sel = Math.max(0, pedal.fx.length - 1); return go('pick'); }
  if (d.c) { pickCat = d.c; fxPage = 0; return draw(); }
  if (d.b) { bank = +d.b; return draw(); }
  if (d.fx) return d.why ? toast(d.why, true) : pick(+d.fx);
  if (d.p) { selectPatch(+d.p).then(() => { if (pedal.program === +d.p) go('play'); }); return; }
  if (d.i !== undefined) {
    const f = pedal.fx[+d.i];
    if (!f) return;
    if (t.classList.contains('tile')) pedal.setEnabled(f.slot, !f.on);
    else { choose(+d.i); draw(); }
  }
});

// ---- touch: knobs, steppers, tile reorder, swipes ---------------------------------------------------------------
let drag = null, swipe = null, hold = null, repeat = 0;
// An upright phone shows the page turned by 90 degrees (iPhones cannot lock landscape). `at` and `box` give positions and
// boxes as the page sees them, whichever way it is turned.
let turned = false, zoom = 1;
const at = e => turned ? { x: e.clientY, y: innerWidth - e.clientX } : { x: e.clientX, y: e.clientY };
const box = el => { const r = el.getBoundingClientRect(); return turned ? { left: r.top, right: r.bottom, width: r.height } : r; };
const scale = () => zoom;
document.addEventListener('pointerdown', e => {
  if (pedal.link !== 'ready' || pedal.busy || e.target.closest('#dlg')) return;
  const pos = at(e);
  const st = e.target.closest('[data-st]');
  if (st) {
    const f = SET[st.dataset.st], d = +st.dataset.d;
    let n = 0;
    const tick = () => { f(d * (++n > 14 ? 5 : 1)); drawPedal(); repeat = setTimeout(tick, n === 1 ? 400 : 80); };
    return tick();
  }
  const k = e.target.closest('.knob');
  if (k) { const f = pedal.fx[sel], p = f?.params[+k.dataset.k]; if (p) drag = { slot: f.slot, cat: f.cat, p, k: +k.dataset.k, ...pos, from: p.value, mode: null }; return; }
  const tile = e.target.closest('#tiles .tile[data-i]');
  if (tile && !e.target.closest('.ed')) hold = { from: +tile.dataset.i, at: +tile.dataset.i, ...pos, on: false,
    t: setTimeout(() => { hold.on = true; demoOrder = pedal.fx; tile.classList.add('lift'); navigator.vibrate?.(15); }, 350) };
  const area = e.target.closest('#pgrid,#fxgrid,#knobs,#tiles');
  if (area) swipe = { ...pos, area };
});
document.addEventListener('pointermove', e => {
  const pos = at(e);
  if (hold) {
    if (!hold.on) { if (Math.hypot(pos.x - hold.x, pos.y - hold.y) > 10) { clearTimeout(hold.t); hold = null; } return; }
    swipe = null;
    const j = [...document.querySelectorAll('#tiles .tile[data-i]')].findIndex(t => { const r = box(t); return pos.x >= r.left && pos.x <= r.right; });
    if (j >= 0 && j !== hold.at) {
      const [f] = demoOrder.splice(hold.at, 1);
      demoOrder.splice(j, 0, f);
      hold.at = j;
      document.querySelector('#tiles .lift')?.classList.remove('lift');
      drawPlay();
      document.querySelector(`#tiles .tile[data-i="${j}"]`).classList.add('lift');
    }
    return;
  }
  if (!drag) return;
  const dx = pos.x - drag.x, dy = drag.y - pos.y;
  if (!drag.mode && Math.hypot(dx, dy) > 8) drag.mode = Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'knob';
  if (drag.mode !== 'knob') return;
  const { p } = drag, v = clamp(Math.round(drag.from + dy / scale() / 120 * Math.max(p.max, 8)), 0, p.max);
  if (v === p.value) return;
  p.value = v;
  pedal.setParam(drag.slot, p.index, v);
  const el = document.querySelector(`.knob[data-k="${drag.k}"]`);
  if (el) { el.outerHTML = knob(p, drag.k, drag.cat); document.querySelector(`.knob[data-k="${drag.k}"]`).classList.add('drag'); }
});
function turnPage(area, d) {
  const step = (cur, n, set) => { const q = cur + d; if (q < 0 || q >= n) return; area.classList.add(d > 0 ? 'out-l' : 'out-r'); setTimeout(() => { set(q); draw(); area.classList.remove('out-l', 'out-r'); }, 150); };
  if (area.id === 'pgrid') step(bank, 5, q => { bank = q; });
  else if (area.id === 'fxgrid') step(fxPage, Math.ceil(byCat.get(pickCat).length / 9), q => { fxPage = q; });
  else if (area.id === 'knobs') step(knobPage, Math.ceil((pedal.fx[sel]?.params.length ?? 0) / 5), q => { knobPage = q; });
  else selectPatch(pedal.program + d);
}
function release(e, cancelled) {
  clearTimeout(repeat);
  const pos = at(e);
  if (hold) {
    clearTimeout(hold.t);
    const { on, from, at } = hold;
    hold = null;
    if (on) {
      shown.delete('tiles');   // it carries the mark of the lifted tile
      markSwipe();
      if (from !== at && !cancelled) move(from, at).finally(() => { demoOrder = null; draw(); });
      else { demoOrder = null; draw(); }
      return;
    }
  }
  if (drag) {
    const dx = pos.x - drag.x, m = drag.mode;
    drag = null;
    if (m === 'knob') shown.delete('knobs');   // the dragged knob drew itself
    if (m) markSwipe();
    if (m === 'swipe' && Math.abs(dx) > 40 && !cancelled) turnPage($('knobs'), dx < 0 ? 1 : -1);
    else draw();
    return;
  }
  if (swipe && !cancelled) {
    const dx = pos.x - swipe.x, dy = pos.y - swipe.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { markSwipe(); turnPage(swipe.area, dx < 0 ? 1 : -1); }
  }
  swipe = null;
}
document.addEventListener('pointerup', e => release(e, false));
document.addEventListener('pointercancel', e => release(e, true));
document.addEventListener('contextmenu', e => e.preventDefault());

$('wifiform').onsubmit = async e => {
  e.preventDefault();
  const body = JSON.stringify({ ssid: $('wssid').value.trim(), password: $('wpass').value, apPassword: $('wap').value });
  try {
    const r = await fetch('/api/wifi', { method: 'POST', body });
    if (!r.ok) throw new Error(await r.text());
    $('wpass').value = $('wap').value = '';
    toast('Saved. The board restarts now');
  } catch (err) { toast(err.message, true); }
};

// ---- pedal events ------------------------------------------------------------------------------------------------------
pedal.on((what, detail) => {
  if (what === 'error') return toast(detail, true);
  if (what === 'program' || (what === 'selected' && screen === 'edit')) follow();
  if (what === 'busy') $('stage').classList.toggle('working', pedal.busy);
  if (what === 'link' && pedal.link === 'ready' && screen === 'tuner') pedal.setTuner(true);
  if (what === 'tunermode') {   // switched with the pedal's footswitch: show it here too, then go back
    if (pedal.tuner.on && screen !== 'tuner') { beforeTuner = screen === 'pick' ? 'edit' : screen; go('tuner'); }
    else if (!pedal.tuner.on && screen === 'tuner') go(beforeTuner);
    return;
  }
  if (what === 'tuner' && screen !== 'tuner') return;
  drawSoon();
});
let drawAsked = false;
function drawSoon() {   // however many messages arrive, one drawing per picture on the screen
  if (drawAsked) return;
  drawAsked = true;
  const now = () => { if (!drawAsked) return; drawAsked = false; cancelAnimationFrame(frame); clearTimeout(late); if (!hold?.on) draw(); };
  const frame = requestAnimationFrame(now), late = setTimeout(now, 100);   // a browser that saves power may hold frames back
}
setInterval(() => { if (screen === 'wifi' && !document.hidden) pedal.measure(); }, 500);
setInterval(() => { if (screen === 'pedal' && pedal.link === 'ready' && !pedal.busy && !document.hidden) pedal.refreshSettings().catch(() => {}); }, 3000);

function fit() {
  turned = innerHeight > innerWidth && matchMedia('(pointer:coarse)').matches;
  // Free space around the camera hole and round corners, as the page sees it: left, right, top, bottom.
  const c = getComputedStyle($('insets')), [t, r, b, l] = ['Top', 'Right', 'Bottom', 'Left'].map(s => parseFloat(c['padding' + s]) || 0);
  const [L, R, T, B] = turned ? [t, b, r, l] : [l, r, t, b];
  const w = (turned ? innerHeight : innerWidth) - L - R, h = (turned ? innerWidth : innerHeight) - T - B, s = $('stage').style;
  // Drawn for 640x360; wider or taller screens get more room instead of black bars.
  zoom = Math.min(w / 640, h / 360);
  s.width = Math.min(1200, w / zoom) + 'px';
  s.height = Math.min(480, h / zoom) + 'px';
  const x = (L - R) / 2, y = (T - B) / 2;
  s.transform = `translate(-50%,-50%) translate(${turned ? `${-y}px,${x}px` : `${x}px,${y}px`}) ${turned ? 'rotate(90deg) ' : ''}scale(${zoom})`;
}
addEventListener('resize', () => { if (document.activeElement?.tagName !== 'INPUT') { fit(); shown.clear(); if (!drag && !hold) draw(); } });   // the phone keyboard must not shrink the page
document.addEventListener('focusout', () => setTimeout(fit, 300));
async function awake() { try { await navigator.wakeLock?.request('screen'); } catch { /* the README says how to allow it */ } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) awake(); });
awake();
const isApp = navigator.standalone || ['fullscreen', 'standalone'].some(m => matchMedia(`(display-mode:${m})`).matches);
$('full').hidden = $('coverfull').hidden = isApp || !document.documentElement.requestFullscreen;
// Chrome on some Android phones keeps an empty strip where the status bar was when the manifest itself asks for "fullscreen".
// So the manifest asks for "standalone" and the page asks for the full screen, which only a touch may do.
document.addEventListener('click', () => {
  const bar = Math.min(window.screen.width, window.screen.height) - Math.min(innerWidth, innerHeight);
  if (isApp && matchMedia('(pointer:coarse)').matches && bar > 8 && !document.fullscreenElement && document.activeElement?.tagName !== 'INPUT')
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).then(() => window.screen.orientation.lock('landscape')).catch(() => {});
});
let installer = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; $('install').hidden = false; });
addEventListener('appinstalled', () => { $('install').hidden = true; });
if ('serviceWorker' in navigator && isSecureContext) {
  const old = navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (old) location.reload(); });   // new board software
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('Not stored on this device: ' + e.message));
}
fit();
draw();
pedal.open();
