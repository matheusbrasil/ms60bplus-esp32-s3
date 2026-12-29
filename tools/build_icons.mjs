// Optional: gives the page the pedal's own effect pictures. Makes web/icons.png and web/icons.json from a folder with the
// .ZD2 and .ZIC files of your pedal:   node tools/build_icons.mjs <folder>
// The pictures are ZOOM's artwork: make them from your own pedal, for your own board, and do not publish them.
// Without them the page draws plain pedals with the effect's name.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { crc32 } from '../web/lib/tools.js';
const W = 72, H = 97, COLS = 11, ROWS = 10, dir = process.argv[2];   // a picture is 72x97, one bit per pixel
if (!dir || !fs.existsSync(dir)) { console.error('Use: node tools/build_icons.mjs <folder with .ZD2 and .ZIC files>'); process.exit(1); }
const json = f => { const u = new URL('../web/' + f, import.meta.url); return fs.existsSync(u) ? JSON.parse(fs.readFileSync(u)) : {}; };
const effects = { ...json('effects.json'), ...json('effects_mine.json') };
const files = new Map(fs.readdirSync(dir).filter(f => /\.ZD2$/i.test(f)).flatMap(f => {
  const b = fs.readFileSync(path.join(dir, f));
  return b.toString('latin1', 0, 4) === 'ZDLF' ? [[b.readUInt32LE(96).toString(16).padStart(8, '0'), f.slice(0, -4)]] : [];
}));
const index = {}, pics = [], known = new Map();
for (const id of Object.keys(effects)) {
  const name = files.get(id) ?? (effects[id].name === 'BPM' ? 'BPM_MDL' : null), f = name && path.join(dir, name + '.ZIC');   // BPM is built in
  if (!f || !fs.existsSync(f)) { console.log('no picture:', id, effects[id].name); continue; }
  if (!known.has(name)) {
    const b = fs.readFileSync(f), at = 8 + b.readUInt32LE(4), w = b.readUInt16LE(8), h = b.readUInt16LE(10);
    if (b.toString('latin1', 0, 4) !== 'ZBMP' || w !== W || h !== H) { console.log('other format:', name, w, h); continue; }
    known.set(name, pics.length);
    pics.push((x, y) => b[at + (y >> 3) * W + x] >> (y & 7) & 1);
  }
  index[id] = known.get(name);
}
if (pics.length > COLS * ROWS) throw new Error('More pictures than the sheet holds: change ROWS here and mask-size in style.css');
const w = W * COLS, h = H * ROWS, stride = 1 + Math.ceil(w / 8), raw = Buffer.alloc(stride * h);
pics.forEach((p, i) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (p(x, y)) { const X = (i % COLS) * W + x, Y = Math.floor(i / COLS) * H + y; raw[Y * stride + 1 + (X >> 3)] |= 128 >> (X & 7); } });
const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(d.length); c.writeUInt32BE(zlib.crc32 ? zlib.crc32(b) : crc32(b) >>> 0); return Buffer.concat([n, b, c]); };
const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 1; head[9] = 3;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255])), chunk('tRNS', Buffer.from([0, 255])), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(new URL('../web/icons.png', import.meta.url), png);
fs.writeFileSync(new URL('../web/icons.json', import.meta.url), JSON.stringify({ cols: COLS, rows: ROWS, index }));
console.log(`${pics.length} pictures for ${Object.keys(index).length} of ${Object.keys(effects).length} effects, ${w}x${h}, ${(png.length / 1024).toFixed(1)} KB`);
