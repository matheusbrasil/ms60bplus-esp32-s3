// A made-up patch bank for the simulator and the tests: 60 patches from 20 chains, then 40 empty ones.
// To use your own patches instead, point SIM_PATCHES at a folder of .zptc files (see docs/DEVELOPMENT.md).
import fs from 'node:fs';
import path from 'node:path';
import { ZoomPatch, EffectSettings } from '../web/lib/ZoomPatch.js';
import { buildPatch, emptyPatch, Pedal } from '../web/pedal.js';

const CHAINS = [   // name, tempo, effects from input to output ("-" in front = switched off)
  ['ROUND FINGER', 120, 'OptComp', 'SB Preamp', 'RoomREV'],
  ['EVERYDAY', 96, 'Bass DRV'],
  ['SLAP DAY', 108, '1176 LMT', 'BassGEQ', '-BassStCho', 'Exciter'],
  ['MUDDY RIVER', 74, 'DYN Comp', 'NYC Muff', 'Low EQ'],
  ['BACK ROW', 132, '160 Comp', 'AG 750'],
  ['PICK ATTACK', 140, 'DYN Comp', '-BassTsDRV', 'AMPG SVT', 'BrghtRoom'],
  ['FUNKY DUCK', 102, 'BassA-Wah', 'BlackOpt', 'BassPEQ'],
  ['LOW TIDE', 66, 'BaOctaver', 'OptComp', 'Hall REV'],
  ['RUST', 125, 'ZNR', 'RC Drive', 'SolidPre', 'High EQ'],
  ['NIGHT BUS', 88, 'Ba Detune', 'AnalogDly', 'SpringREV'],
  ['WIDE ROAD', 112, 'Glam Comp', 'TriChorus', 'Delay', 'RoomREV'],
  ['FUZZY LOGIC', 118, 'BaFzSmile', 'BassGEQ', 'A-Filter'],
  ['ROBOT WALK', 124, 'Z-Synth', 'EnvFilter', 'Phaser'],
  ['SOFT FOCUS', 70, 'SlowATTCK', 'ChorusOne', 'ModDelay', 'AirReverb'],
  ['STUDIO DI', 120, '1176 LMT', '1073 Pre', 'BassPEQ'],
  ['GARAGE', 150, 'EP Drive', 'B-MAN100'],
  ['SUB FLOOR', 80, 'Ba AnaOct', 'DualComp', 'Dark Pre'],
  ['SLOW WAVE', 60, 'TheVibe', 'TapeEcho'],
  ['FRETLESS SKY', 72, 'Fretless', 'OptComp', 'BaVinFLNG', 'Hall REV'],
  ['FULL HOUSE', 116, 'ZNR', 'DYN Comp', 'BassPEQ', 'Bass DRV', 'BassStCho', 'RoomREV'],
];

function demo(effects) {
  const byName = new Map([...effects].map(([id, d]) => [d.name, id]));
  const make = ([name, tempo, ...chain], round) => {
    const p = ZoomPatch.fromPatchData(emptyPatch());
    p.name = Pedal.layoutName(round ? `${name} ${round + 1}` : name);
    p.descriptionEnglish = 'Made up for the simulator.';
    p.tempo = tempo + 4 * round;
    chain.reverse().forEach((word, slot) => {      // the pedal counts slots from the output
      const id = byName.get(word.replace(/^-/, '')), d = effects.get(id);
      if (!d) throw new Error('Demo patch with an unknown effect: ' + word);
      const s = new EffectSettings(12);
      s.id = id; s.enabled = word[0] !== '-';
      d.params.forEach((q, i) => { s.parameters[i] = Math.min(q.max, q.def + (q.hidden ? 0 : round)); });
      if (slot) p.addEffectInSlot(slot, s); else p.changeEffectInSlot(0, s);
    });
    return buildPatch(p);
  };
  return Array.from({ length: 100 }, (_, i) => i < 60 ? make([...CHAINS[i % CHAINS.length]], Math.floor(i / CHAINS.length)) : emptyPatch());
}

export function patchBank(effects, folder = process.env.SIM_PATCHES) {
  const bank = demo(effects);
  if (!folder) return bank;
  const files = fs.readdirSync(folder).filter(f => /\.zptc$/i.test(f)).sort().slice(0, 100);
  if (!files.length) throw new Error('No .zptc files in ' + folder);
  files.forEach((f, i) => { const d = new Uint8Array(848); d.set(fs.readFileSync(path.join(folder, f)).subarray(0, 848)); bank[i] = d; });
  return bank;
}
