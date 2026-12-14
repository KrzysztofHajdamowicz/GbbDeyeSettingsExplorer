// Inverter models the app knows, and how it tells them apart.
//
// lv3  Deye three-phase, low-voltage battery (SUN-*K-SG0xLP3): the base map in
//      settings-map.js, from "MODBUS RTU Three-Phase Energy Storage
//      Communication Protocol V105.4".
// hv3  Deye three-phase, high-voltage battery (SUN-*K-SG01HP3 and the like):
//      same register numbers as lv3 (same V105.4 document), but battery
//      voltages are in 0.1 V and several power registers in 10 W. The list of
//      scaled registers follows ha-solarman's deye_p3.yaml, whose LV/HV scale
//      pairs are tested on a 25K-SG01HP3 and a 12K-SG04LP3.
// lv1  Deye single-phase, low-voltage battery (SUN-*K-SG0xLP1), from the
//      single-phase "Modbus RTU Protocol" V119. Most settings sit 102
//      registers above their three-phase twins (98 -> 200 ... 191 -> 293), with
//      exceptions noted below; live values use their own block (59-196).
//
// detect() reads the identity block (0-54) and picks one of them; see
// docs/autodiscovery.md for the algorithm and its reasoning.

import { SETTINGS_LV3, LIVE_LV3, SETTINGS, LIVE, f, u32 } from './settings-map.js';

const byIdLv3 = Object.fromEntries(SETTINGS_LV3.map((s) => [s.id, s]));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// ---- hv3 ------------------------------------------------------------------

// Register -> [scale, max] for the HV model. Voltages: LV 0.01 V, HV 0.1 V.
// Powers: LV 1 W, HV 10 W (max = largest raw value ha-solarman accepts x 10).
const HV_VOLT = [99, 100, 101, 118, 119, 120, 123, 126, ...range(160, 165)];
const HV_POWER = { 104: 10000, 143: 80000, 190: 22000, 191: 80000, 340: 128000, ...Object.fromEntries(range(154, 159).map((r) => [r, 128000])) };

function hvSetting(s) {
  if (HV_VOLT.includes(s.reg)) return { ...s, scale: 0.1, min: 0, max: 800 };
  if (s.reg in HV_POWER) return { ...s, scale: 10, step: 10, max: HV_POWER[s.reg] };
  return s;
}

const LIVE_HV3 = {
  ...LIVE_LV3,
  battV: { ...LIVE_LV3.battV, scale: 0.1 },
  battP: { ...LIVE_LV3.battP, scale: 10 },
  pv1P: { ...LIVE_LV3.pv1P, scale: 10 },
  pv2P: { ...LIVE_LV3.pv2P, scale: 10 },
};

// ---- lv1 ------------------------------------------------------------------

// Fields that keep their three-phase meaning at a new register. A number is
// the new register; an object overrides more than the register.
const LV1_MOVES = {
  battCapacity: 204,
  maxCharge: { reg: 210, max: 185 },
  maxDischarge: { reg: 211, max: 185 },
  activateBatt: 214,
  genStartV: 225, genStartSoc: 226, genChargeA: { reg: 227, max: 185 },
  gridStartV: 228, gridStartSoc: 229, gridChargeA: { reg: 230, max: 185 },
  genCharge: 231, gridCharge: 232,
  gridSignal: 242, genSignal: 242,
  genMaxRun: 223, genDown: 224,
  lithiumMode: 325,
  shutdownSoc: 217, restartSoc: 218, lowBattSoc: 219,
  shutdownV: 220, restartV: 221, lowBattV: 222,
  equalV: 201, absorbV: 202, floatV: 203,
  // Communication board settings: 228 on three-phase, 330 here.
  timeSync: 330, beep: 330, clock24: 330, autoDim: 330,
  year: 22, month: 22, day: 23, hour: 23, minute: 24,
  zeroExport: 206,
  energyPriority: 243,
  limitMode: 244,
  maxSell: { reg: 245, max: 8000 },
  solarSell: 247,
  // "MaxSolar_Power (old)"; three-phase uses 340.
  maxSolar: { reg: 53, unverified: 'single-phase register 53 "MaxSolar_Power (old)"' },
  gridPeakShave: { reg: 293, max: 16000 },
  genPeakShave: { reg: 292, max: 16000 },
  touEnable: 248, touMon: 248, touTue: 248, touWed: 248, touThu: 248, touFri: 248, touSat: 248, touSun: 248,
  genPortMode: 235,
  genToGrid: 291,
  // Three-phase keeps this at 131; single-phase moved it to 329.
  acCoupleFrz: 329,
  smartOffSoc: 237, smartOnSoc: 239,
  reconnectTime: 282,
  arcFault: 283,
  ctRatio: 327,
};
for (let n = 1; n <= 6; n++) {
  LV1_MOVES[`tou${n}Time`] = 249 + n;
  LV1_MOVES[`tou${n}Power`] = { reg: 255 + n, max: 8000 };
  LV1_MOVES[`tou${n}Volt`] = 261 + n;
  LV1_MOVES[`tou${n}Soc`] = 267 + n;
  LV1_MOVES[`tou${n}Grid`] = 273 + n;
  LV1_MOVES[`tou${n}Gen`] = 273 + n;
}

const lv1Bit = (id, reg, bit, label, pl, group, extra = {}) => ({ id, kind: 'bool', reg, bit, label, pl, group, ...extra });

// Fields whose single-phase register differs in more than its number.
const LV1_OWN = [
  {
    ...byIdLv3.battMode,
    regs: [200, 213],
    unverified: 'LCD option ↔ registers 200 (0 lead-acid, 1 lithium) and 213 (0 voltage, 1 SOC, 2 no battery)',
    decode: (r) => {
      if (r[200] === undefined || r[213] === undefined) return undefined;
      if (r[213] === 2) return 'none';
      if (r[200] === 1) return 'lithium';
      return r[213] === 0 ? 'volt' : 'pct';
    },
    encode: (v) => ({ lithium: { 200: 1, 213: 1 }, volt: { 200: 0, 213: 0 }, pct: { 200: 0, 213: 1 }, none: { 213: 2 } })[v],
  },
  // Register 280 holds single flags here, not the three-phase two-bit pairs:
  // bits 4-7 gen peak shaving, 8-11 grid peak shaving, 12 On Grid always on,
  // 15 DRM.
  lv1Bit('gridPeakShaveOn', 280, 8, 'Grid Peak Shaving', 'Peak shaving z sieci', 'work', { managed: true, unverified: 'register 280 bits 8-11: 0 disable, 1 enable' }),
  lv1Bit('genPeakShaveOn', 280, 4, 'Gen Peak Shaving', 'Peak shaving z generatora', 'gen', { managed: true, unverified: 'register 280 bits 4-7: 0 disable, 1 enable' }),
  lv1Bit('onGridAlwaysOn', 280, 12, 'On Grid always on', 'On Grid zawsze włączone', 'gen', { managed: true, unverified: 'register 280 bit 12' }),
  lv1Bit('drm', 280, 15, 'DRM', 'DRM', 'advanced', { readonly: true }),
  lv1Bit('acCoupleGrid', 326, 6, 'AC couple on grid side', 'AC couple po stronie sieci', 'gen', { unverified: 'register 326 bit 6 "AC to grid", bit 7 "AC to load"' }),
  lv1Bit('acCoupleLoad', 326, 7, 'AC couple on load side', 'AC couple po stronie odbiorów', 'gen', { unverified: 'register 326 bit 6 "AC to grid", bit 7 "AC to load"' }),
  { id: 'gridMode', kind: 'enum', reg: 284, label: 'Grid Mode', pl: 'Kodeks sieciowy', group: 'grid', readonly: true,
    options: { 0: 'General Standard', 1: 'UL1741 & IEEE1547', 2: 'CPUC RULE21', 3: 'SRD-UL1741', 4: 'CEI 0-21' } },
  { id: 'gridFreq', kind: 'enum', reg: 285, label: 'Grid Frequency', pl: 'Częstotliwość sieci', group: 'grid', readonly: true, options: { 0: '50HZ', 1: '60HZ' } },
  { id: 'gridType', kind: 'enum', reg: 286, label: 'Grid Type', pl: 'Rodzaj sieci', group: 'grid', readonly: true,
    options: { 0: 'Single-phase', 1: 'Split-phase 120/240V', 2: 'Three-phase 120/208V', 3: 'Single-phase 120V' } },
  f({ id: 'protHV1', reg: 287, scale: 0.1, label: 'Grid Vol High', pl: 'Zabezpieczenie: maks. napięcie', unit: 'V', group: 'grid', readonly: true }),
  f({ id: 'protLV1', reg: 288, scale: 0.1, label: 'Grid Vol Low', pl: 'Zabezpieczenie: min. napięcie', unit: 'V', group: 'grid', readonly: true }),
  f({ id: 'protHf1', reg: 289, scale: 0.01, label: 'Grid Hz High', pl: 'Zabezpieczenie: maks. częstotliwość', unit: 'Hz', group: 'grid', readonly: true }),
  f({ id: 'protLf1', reg: 290, scale: 0.01, label: 'Grid Hz Low', pl: 'Zabezpieczenie: min. częstotliwość', unit: 'Hz', group: 'grid', readonly: true }),
];

function lv1Settings() {
  const own = new Map(LV1_OWN.map((s) => [s.id, s]));
  const out = [];
  for (const s of SETTINGS_LV3) {
    if (own.has(s.id)) { out.push(own.get(s.id)); own.delete(s.id); continue; }
    const m = LV1_MOVES[s.id];
    if (m === undefined) continue;
    out.push({ ...s, ...(typeof m === 'number' ? { reg: m } : m) });
  }
  return [...out, ...own.values()];
}

// Power registers 167-172, 176-179 and 190 count in 10 W when register 54
// ("AC power ratio") reads 10, in 1 W otherwise.
function lv1Live(powerScale) {
  const p = (reg) => f({ reg, signed: true, scale: powerScale, unit: 'W' });
  return {
    runState: { ...LIVE_LV3.runState, reg: 59 },
    pv1V: f({ reg: 109, scale: 0.1, unit: 'V' }), pv1I: f({ reg: 110, scale: 0.1, unit: 'A' }), pv1P: f({ reg: 186, unit: 'W' }),
    pv2V: f({ reg: 111, scale: 0.1, unit: 'V' }), pv2I: f({ reg: 112, scale: 0.1, unit: 'A' }), pv2P: f({ reg: 187, unit: 'W' }),
    pvToday: f({ reg: 108, scale: 0.1, unit: ' KWH' }), pvTotal: { ...u32(96, 0.1), unit: ' KWH' },
    battSoc: f({ reg: 184, unit: '%' }), battV: f({ reg: 183, scale: 0.01, unit: 'V' }),
    battI: f({ reg: 191, scale: 0.01, signed: true, unit: ' A' }), battP: p(190),
    battTemp: f({ reg: 182, scale: 0.1, offset: 1000, unit: 'C' }),
    gridP: p(169), gridHz: f({ reg: 79, scale: 0.01, unit: 'Hz' }),
    ct1: p(170), ct2: p(171), ld1: p(167), ld2: p(168),
    gridV1: f({ reg: 150, scale: 0.1, unit: 'V' }), gridV2: f({ reg: 151, scale: 0.1, unit: 'V' }),
    gridI1: f({ reg: 160, scale: 0.01, signed: true, unit: 'A' }), gridI2: f({ reg: 161, scale: 0.01, signed: true, unit: 'A' }),
    buyToday: f({ reg: 76, scale: 0.1, unit: ' KWH' }), buyTotal: { ...u32(78, 0.1, 80), unit: ' KWH' }, // 79 is the grid frequency
    sellToday: f({ reg: 77, scale: 0.1, unit: ' KWH' }), sellTotal: { ...u32(81, 0.1), unit: ' KWH' },
    loadP: p(178), loadToday: f({ reg: 84, scale: 0.1, unit: ' KWH' }), loadTotal: { ...u32(85, 0.1), unit: ' KWH' },
    loadV1: f({ reg: 157, scale: 0.1, unit: 'V' }), loadV2: f({ reg: 158, scale: 0.1, unit: 'V' }),
    loadP1: p(176), loadP2: p(177),
    invV1: f({ reg: 154, scale: 0.1, unit: 'V' }), invV2: f({ reg: 155, scale: 0.1, unit: 'V' }),
    invI1: f({ reg: 164, scale: 0.01, signed: true, unit: 'A' }), invI2: f({ reg: 165, scale: 0.01, signed: true, unit: 'A' }),
    invP1: f({ reg: 173, signed: true, unit: 'W' }), invP2: f({ reg: 174, signed: true, unit: 'W' }), invP: f({ reg: 175, signed: true, unit: 'W' }),
    invHz: f({ reg: 193, scale: 0.01, unit: 'Hz' }),
    acTemp: f({ reg: 91, scale: 0.1, offset: 1000, unit: 'C' }),
    battToday: f({ reg: 70, scale: 0.1, unit: ' KWH' }), battDisToday: f({ reg: 71, scale: 0.1, unit: ' KWH' }),
  };
}

// ---- models ---------------------------------------------------------------

export const PROFILES = {
  lv3: { id: 'lv3', name: 'Deye 3F LV', pl: 'Deye 3-fazowy, bateria niskonapięciowa', en: 'Deye three-phase, low-voltage battery', factory: true, settings: () => SETTINGS_LV3, live: () => LIVE_LV3 },
  hv3: { id: 'hv3', name: 'Deye 3F HV', pl: 'Deye 3-fazowy, bateria wysokonapięciowa', en: 'Deye three-phase, high-voltage battery', factory: true, settings: () => SETTINGS_LV3.map(hvSetting), live: () => LIVE_HV3 },
  lv1: { id: 'lv1', name: 'Deye 1F LV', pl: 'Deye 1-fazowy, bateria niskonapięciowa', en: 'Deye single-phase, low-voltage battery', factory: false, settings: lv1Settings, live: (d) => lv1Live(d?.powerScale ?? 1) },
};

// Replaces the active field lists in place (importers hold these objects).
export function applyProfile(id, device) {
  const p = PROFILES[id];
  SETTINGS.splice(0, SETTINGS.length, ...p.settings(device));
  for (const k of Object.keys(LIVE)) delete LIVE[k];
  Object.assign(LIVE, p.live(device));
  return p;
}

// ---- detection --------------------------------------------------------------

// Identity block read before anything else: one FC03 request for 0-54.
export const ID_START = 0;
export const ID_COUNT = 55;
// Fallback when the device refuses the longer read.
export const ID_COUNT_SHORT = 23;

// Register 0 ("device type"). Some firmware reports only the family digit
// (0x0005 instead of 0x0500); both forms are accepted.
const FAMILIES = {
  0x0200: 'string', 0x0002: 'string',
  0x0300: 'lv1', 0x0003: 'lv1',
  0x0400: 'micro', 0x0004: 'micro',
  0x0500: 'lv3', 0x0005: 'lv3',
  0x0600: 'hv3', 0x0601: 'hv3', 0x0006: 'hv3', 0x0007: 'hv3', 0x0008: 'hv3',
};

const word32 = (r, lo) => (r[lo] === undefined || r[lo + 1] === undefined ? undefined : ((r[lo + 1] << 16) >>> 0) + r[lo]);

function serialOf(r) {
  let s = '';
  for (let a = 3; a <= 7; a++) {
    if (r[a] === undefined) return null;
    s += String.fromCharCode(r[a] >> 8, r[a] & 0xff);
  }
  return s;
}

// raw: register -> word for at least 0-22. Returns
// { model, deviceType, serial, ratedW, mppt, phases, powerScale, notes[] }
// where model is 'lv3' | 'hv3' | 'lv1' | null (not supported / not a Deye).
export function detect(raw) {
  const notes = [];
  const dt = raw[0];
  const family = FAMILIES[dt] ?? null;
  const serial = serialOf(raw);
  const out = { model: null, family, deviceType: dt, serial, ratedW: undefined, mppt: undefined, phases: undefined, powerScale: 1, notes };
  if (dt === undefined) { notes.push('noType'); return out; }
  if (!serial || !/^[0-9A-Z]{10}$/.test(serial)) notes.push('oddSerial');
  if (!family) { notes.push('unknownType'); return out; }
  if (family === 'string' || family === 'micro') { notes.push('notHybrid'); return out; }

  // MPPTs and phases: high byte's low nibble / low nibble. 0x0503 = 5 MPPT, 3-phase.
  const mp = family === 'lv1' ? raw[18] : raw[22];
  if (mp !== undefined) { out.mppt = (mp >> 8) & 0x0f; out.phases = mp & 0x0f; }
  const rated = word32(raw, family === 'lv1' ? 16 : 20);
  if (rated !== undefined) out.ratedW = rated / 10;

  if (family === 'lv1') {
    // Register 8 on single-phase models: 0-2 single-phase, 3 three-phase, 8 single-phase storage.
    if (raw[8] === 3 || out.phases === 3) notes.push('lv1ThreePhase');
    out.powerScale = raw[54] === 10 ? 10 : 1;
  } else {
    // Register 14 high byte 0x20 marks three-phase LV firmware.
    const lvMark = raw[14] !== undefined && raw[14] >> 8 === 0x20;
    if (family === 'hv3' && lvMark) notes.push('hvWithLvMark');
    if (out.phases !== undefined && out.phases !== 3) notes.push('notThreePhase');
  }
  out.model = family;
  return out;
}
