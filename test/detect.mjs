// Unit checks for profiles.detect() and the model register maps.
// Usage: node test/detect.mjs
import { detect, PROFILES } from '../src/profiles.js';
import { regsOf } from '../src/codec.js';

const sn = (s) => Object.fromEntries([0, 1, 2, 3, 4].map((i) => [3 + i, (s.charCodeAt(2 * i) << 8) | s.charCodeAt(2 * i + 1)]));
const fail = [];
const expect = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) fail.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };

let d = detect({ 0: 0x0500, ...sn('2304123456'), 14: 0x2001, 20: 120000 & 0xffff, 21: 1, 22: 0x0203 });
expect('lv3 model', d.model, 'lv3'); expect('lv3 rated', d.ratedW, 12000); expect('lv3 mppt/phases', [d.mppt, d.phases], [2, 3]); expect('lv3 notes', d.notes, []);
d = detect({ 0: 0x0005, ...sn('2304123456'), 22: 0x0203 });
expect('legacy 0x0005', d.model, 'lv3');
d = detect({ 0: 0x0601, ...sn('2304123456'), 14: 0x2001, 22: 0x0203 });
expect('hv3 model', d.model, 'hv3'); expect('hv3 with LV mark', d.notes, ['hvWithLvMark']);
d = detect({ 0: 0x0300, ...sn('2304123456'), 8: 8, 18: 0x0201, 54: 10 });
expect('lv1 model', d.model, 'lv1'); expect('lv1 power scale', d.powerScale, 10); expect('lv1 mppt/phases', [d.mppt, d.phases], [2, 1]);
d = detect({ 0: 0x0200, ...sn('2304123456') });
expect('string inverter', [d.model, d.notes], [null, ['notHybrid']]);
d = detect({ 0: 0x1234, ...sn('2304123456') });
expect('unknown', [d.model, d.notes], [null, ['unknownType']]);
d = detect({ 0: 0x0500, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 22: 0x0203 });
expect('odd serial', d.notes, ['oddSerial']);

// Every model: unique ids, no two whole-word fields on one register, regs in range.
for (const p of Object.values(PROFILES)) {
  const list = p.settings({ powerScale: 1 });
  const ids = new Set();
  const whole = new Map();
  for (const s of list) {
    if (ids.has(s.id)) fail.push(`${p.id}: duplicate id ${s.id}`);
    ids.add(s.id);
    for (const r of regsOf(s)) if (!(r >= 0 && r < 1000)) fail.push(`${p.id}: ${s.id} register ${r}`);
    const isWhole = (s.kind === 'num' || s.kind === 'time') && !s.byte && !s.regs;
    if (isWhole) { if (whole.has(s.reg)) fail.push(`${p.id}: ${s.id} and ${whole.get(s.reg)} both own register ${s.reg}`); whole.set(s.reg, s.id); }
  }
}
// Single-phase must not touch the three-phase-only blocks.
for (const s of PROFILES.lv1.settings()) for (const r of regsOf(s)) if (r >= 500) fail.push(`lv1: ${s.id} reads three-phase register ${r}`);
for (const [k, v] of Object.entries(PROFILES.lv1.live({ powerScale: 1 }))) for (const r of regsOf(v)) if (r >= 500) fail.push(`lv1 live ${k}: ${r}`);
// HV scales.
const hv = Object.fromEntries(PROFILES.hv3.settings().map((s) => [s.id, s]));
expect('hv equalV scale', hv.equalV.scale, 0.1); expect('hv maxSell scale', hv.maxSell.scale, 10); expect('hv tou1Volt scale', hv.tou1Volt.scale, 0.1); expect('hv maxCharge scale', hv.maxCharge.scale, 1);

if (fail.length) { console.error('FAIL\n' + fail.join('\n')); process.exitCode = 1; } else console.log('PASS');
