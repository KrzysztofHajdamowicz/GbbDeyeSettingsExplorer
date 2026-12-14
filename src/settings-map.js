// Deye LV three-phase settings and live values the app reads and writes.
// Register numbers, scales and ranges come from "MODBUS RTU Three-Phase
// Energy Storage Communication Protocol V105.4" (docs/Deye LV Modbus RTU
// protocol specification). Factory-menu placement comes from photos of the
// owner's inverter LCD (2026-12-14). `unverified` marks a mapping that
// neither source states outright; the UI shows it.
//
// Only fields listed here are ever written. The settings block (60-499)
// also holds factory-reset, EEPROM-init, test and calibration registers;
// those are deliberately absent.

import { s16 } from './codec.js';

export const f = (o) => ({ kind: 'num', scale: 1, ...o });

// ---- settings -------------------------------------------------------------

export const SETTINGS_LV3 = [
  // Battery Setting, page "Batt set1"
  {
    id: 'battMode', kind: 'choice', regs: [98, 111], label: 'Batt Mode', pl: 'Tryb baterii', group: 'battery',
    options: { lithium: 'Lithium', volt: 'Use Batt V', pct: 'Use Batt %', none: 'No Batt' },
    unverified: 'LCD option ↔ registers 98 (0 lead-acid, 1 lithium) and 111 (0 voltage, 1 SOC, 2 no battery)',
    decode: (r) => {
      if (r[98] === undefined || r[111] === undefined) return undefined;
      if (r[111] === 2) return 'none';
      if (r[98] === 1) return 'lithium';
      return r[111] === 0 ? 'volt' : 'pct';
    },
    encode: (v, r) => ({
      lithium: { 98: 1, 111: 1 }, volt: { 98: 0, 111: 0 }, pct: { 98: 0, 111: 1 }, none: { 111: 2 },
    })[v],
  },
  f({ id: 'battCapacity', reg: 102, label: 'Batt Capacity', pl: 'Pojemność baterii', unit: 'Ah', min: 0, max: 2000, group: 'battery' }),
  f({ id: 'maxCharge', reg: 108, label: 'Max A Charge', pl: 'Maks. prąd ładowania', unit: 'A', min: 0, max: 350, group: 'battery', managed: true }),
  f({ id: 'maxDischarge', reg: 109, label: 'Max A Discharge', pl: 'Maks. prąd rozładowania', unit: 'A', min: 0, max: 350, group: 'battery', managed: true }),
  { id: 'activateBatt', kind: 'bool', reg: 112, bit: 0, invert: true, label: 'Activate Battery', pl: 'Wybudzanie baterii (Activate Battery)', group: 'battery',
    unverified: 'register 112 bit 0 is "battery 1 wake-up, 0 = enabled"' },

  // Battery Setting, page "Batt set2": Gen column / Grid column
  f({ id: 'genStartSoc', reg: 124, byte: 'lo', label: 'Gen Start', pl: 'Start ładowania z generatora', unit: '%', min: 0, max: 100, group: 'charge', when: (v) => v.battMode !== 'volt' }),
  f({ id: 'genStartV', reg: 123, scale: 0.01, label: 'Gen Start', pl: 'Start ładowania z generatora', unit: 'V', min: 38, max: 63, group: 'charge', when: (v) => v.battMode === 'volt' }),
  f({ id: 'gridStartSoc', reg: 127, byte: 'lo', label: 'Grid Start', pl: 'Start ładowania z sieci', unit: '%', min: 0, max: 100, group: 'charge', when: (v) => v.battMode !== 'volt' }),
  f({ id: 'gridStartV', reg: 126, scale: 0.01, label: 'Grid Start', pl: 'Start ładowania z sieci', unit: 'V', min: 38, max: 63, group: 'charge', when: (v) => v.battMode === 'volt' }),
  f({ id: 'genChargeA', reg: 125, label: 'Gen A', pl: 'Prąd ładowania z generatora', unit: 'A', min: 0, max: 350, group: 'charge' }),
  f({ id: 'gridChargeA', reg: 128, label: 'Grid A', pl: 'Prąd ładowania z sieci', unit: 'A', min: 0, max: 350, group: 'charge', managed: true }),
  { id: 'genCharge', kind: 'bool', reg: 129, bit: 0, label: 'Gen Charge', pl: 'Ładowanie z generatora', group: 'charge' },
  { id: 'gridCharge', kind: 'bool', reg: 130, bit: 0, label: 'Grid Charge', pl: 'Ładowanie z sieci', group: 'charge' },
  { id: 'genSignal', kind: 'bool', reg: 140, bit: 1, label: 'Gen Signal', pl: 'Sygnał generatora', group: 'charge' },
  { id: 'gridSignal', kind: 'bool', reg: 140, bit: 0, label: 'Grid Signal', pl: 'Sygnał sieci', group: 'charge' },
  f({ id: 'genMaxRun', reg: 121, scale: 0.1, label: 'Gen Max Run Time', pl: 'Maks. czas pracy generatora', unit: ' h', min: 0, max: 24, group: 'charge' }),
  f({ id: 'genDown', reg: 122, scale: 0.1, label: 'Gen Down Time', pl: 'Czas schładzania generatora', unit: ' h', min: 0, max: 24, group: 'charge' }),

  // Battery Setting, page "Batt set3"
  { id: 'lithiumMode', kind: 'enum', reg: 223, label: 'Lithium Mode', pl: 'Protokół BMS (Lithium Mode)', group: 'battery',
    // Protocol list from the owner, 2026-12-14. `lcd` is the short name the
    // inverter shows next to the number.
    options: {
      0: '00 · CAN: Pylontech (ZTE), DLG, PYLON, SOLAX (generic CAN)',
      1: '01 · RS485: Tianbangda (Modbus)',
      2: '02 · KOK',
      3: '03 · Keith',
      4: '04 · Tuopai',
      5: '05 · RS485: Pylontech',
      6: '06 · RS485: Jielisi',
      7: '07 · RS485: Sunwoda',
      8: '08 · RS485: Xinruineng',
      9: '09 · RS485: Tianbangda',
      10: '10 · CAN: Shenggao Electric',
    },
    lcd: { 0: 'PYLON' }, numeric: true, min: 0, max: 99 },
  f({ id: 'shutdownSoc', reg: 115, label: 'Shutdown', pl: 'Wyłączenie przy', unit: '%', min: 0, max: 100, group: 'battery', when: (v) => v.battMode !== 'volt' }),
  f({ id: 'lowBattSoc', reg: 117, label: 'Low Batt', pl: 'Niski poziom baterii', unit: '%', min: 0, max: 100, group: 'battery', when: (v) => v.battMode !== 'volt' }),
  f({ id: 'restartSoc', reg: 116, label: 'Restart', pl: 'Ponowne załączenie przy', unit: '%', min: 0, max: 100, group: 'battery', when: (v) => v.battMode !== 'volt' }),
  f({ id: 'shutdownV', reg: 118, scale: 0.01, label: 'Shutdown', pl: 'Wyłączenie przy', unit: 'V', min: 38, max: 61, group: 'battery', when: (v) => v.battMode === 'volt' }),
  f({ id: 'lowBattV', reg: 120, scale: 0.01, label: 'Low Batt', pl: 'Niski poziom baterii', unit: 'V', min: 38, max: 61, group: 'battery', when: (v) => v.battMode === 'volt' }),
  f({ id: 'restartV', reg: 119, scale: 0.01, label: 'Restart', pl: 'Ponowne załączenie przy', unit: 'V', min: 38, max: 61, group: 'battery', when: (v) => v.battMode === 'volt' }),

  // Lead-acid charging voltages (shown only without BMS)
  f({ id: 'equalV', reg: 99, scale: 0.01, label: 'Equalization V', pl: 'Napięcie wyrównawcze', unit: 'V', min: 38, max: 61, group: 'battery', when: (v) => v.battMode === 'volt' || v.battMode === 'pct' }),
  f({ id: 'absorbV', reg: 100, scale: 0.01, label: 'Absorption V', pl: 'Napięcie absorpcji', unit: 'V', min: 38, max: 61, group: 'battery', when: (v) => v.battMode === 'volt' || v.battMode === 'pct' }),
  f({ id: 'floatV', reg: 101, scale: 0.01, label: 'Float V', pl: 'Napięcie podtrzymania', unit: 'V', min: 38, max: 61, group: 'battery', when: (v) => v.battMode === 'volt' || v.battMode === 'pct' }),

  // Basic Setting, page "Basic Set1". Register 228 packs two-bit switches.
  { id: 'timeSync', kind: 'bool2', reg: 228, shift: 0, label: 'Time Syncs', pl: 'Synchronizacja czasu', group: 'basic', unverified: 'register 228 bits 0-1' },
  { id: 'beep', kind: 'bool2', reg: 228, shift: 2, label: 'Beep', pl: 'Dźwięk', group: 'basic', unverified: 'register 228 bits 2-3' },
  { id: 'autoDim', kind: 'bool2', reg: 228, shift: 6, label: 'Auto Dim', pl: 'Przyciemnianie ekranu', group: 'basic', unverified: 'register 228 bits 6-7' },
  { id: 'clock24', kind: 'bool2', reg: 228, shift: 4, label: '24-Hour', pl: 'Zegar 24-godzinny', group: 'basic', unverified: 'register 228 bits 4-5 are "AM/PM"; direction unknown' },
  f({ id: 'year', reg: 62, byte: 'hi', offset: -2000, label: 'Year', pl: 'Rok', group: 'basic', readonly: true }),
  f({ id: 'month', reg: 62, byte: 'lo', label: 'Month', pl: 'Miesiąc', group: 'basic', readonly: true }),
  f({ id: 'day', reg: 63, byte: 'hi', label: 'Day', pl: 'Dzień', group: 'basic', readonly: true }),
  f({ id: 'hour', reg: 63, byte: 'lo', label: 'Hour', pl: 'Godzina', group: 'basic', readonly: true }),
  f({ id: 'minute', reg: 64, byte: 'hi', label: 'Minute', pl: 'Minuta', group: 'basic', readonly: true }),
  // Shown on the LCD but never written from here: Factory Reset (register
  // 81) and "Lock out all changes" (register unknown).

  // System Work Mode, page "Work Mode1"
  { id: 'limitMode', kind: 'enum', reg: 142, label: 'Work Mode', pl: 'Tryb pracy', group: 'work', managed: true,
    options: { 0: 'Selling First', 1: 'Zero Export To Load', 2: 'Zero Export To CT' } },
  f({ id: 'maxSolar', reg: 340, label: 'Max Solar Power', pl: 'Maks. moc PV', unit: 'W', min: 0, max: 65000, group: 'work', managed: true }),
  { id: 'solarSell', kind: 'bool', reg: 145, bit: 0, label: 'Solar Sell', pl: 'Sprzedaż nadwyżki PV', group: 'work',
    unverified: 'the LCD shows Solar Sell twice (Zero Export To Load / To CT); both are mapped to register 145' },
  f({ id: 'maxSell', reg: 143, label: 'Max Sell Power', pl: 'Maks. moc oddawana do sieci', unit: 'W', min: 0, max: 65000, group: 'work', managed: true }),
  f({ id: 'zeroExport', reg: 104, label: 'Zero-export Power', pl: 'Moc zero-export', unit: 'W', min: 0, max: 1000, group: 'work' }),
  // Inverters read back 0/1 here; bit 1 is kept as read on writes.
  { id: 'energyPriority', kind: 'enum', reg: 141, mask: 0b1, label: 'Energy pattern', pl: 'Priorytet energii', group: 'work',
    options: { 0: 'Batt First', 1: 'Load First' }, unverified: 'register 141 bit 0: 0 battery first, 1 load first' },
  { id: 'gridPeakShaveOn', kind: 'bool2', reg: 178, shift: 4, label: 'Grid Peak Shaving', pl: 'Peak shaving z sieci', group: 'work', managed: true },
  f({ id: 'gridPeakShave', reg: 191, label: 'Grid Peak Shaving Power', pl: 'Peak shaving z sieci: moc', unit: 'W', min: 0, max: 65000, group: 'work', managed: true }),
  // "Grid Peak Shaving" checkbox: enable bit not identified in the register map.

  // System Work Mode, page "Work Mode2": Time of Use table
  { id: 'touEnable', kind: 'bool', reg: 146, bit: 0, label: 'Time Of Use', pl: 'Harmonogram (Time of Use)', group: 'tou' },
  ...[1, 2, 3, 4, 5, 6].flatMap((n) => [
    { id: `tou${n}Grid`, kind: 'bool', reg: 171 + n, bit: 0, label: 'Grid Charge', pl: 'Ładuj z sieci', group: 'tou', slot: n, col: 'grid', managed: true },
    { id: `tou${n}Gen`, kind: 'bool', reg: 171 + n, bit: 1, label: 'Gen', pl: 'Ładuj z gen.', group: 'tou', slot: n, col: 'gen', managed: true },
    { id: `tou${n}Sell`, kind: 'bool', reg: 171 + n, bit: 5, label: 'Sell', pl: 'Sprzedaż', group: 'tou', slot: n, col: 'sell', managed: true },
    { id: `tou${n}Time`, kind: 'time', reg: 147 + n, label: 'Time', pl: 'Od', group: 'tou', slot: n, col: 'time', managed: true },
    f({ id: `tou${n}Power`, reg: 153 + n, label: 'power', pl: 'Moc', unit: 'W', min: 0, max: 65000, group: 'tou', slot: n, col: 'power', managed: true }),
    f({ id: `tou${n}Volt`, reg: 159 + n, scale: 0.01, label: 'Batt', pl: 'Bateria', unit: 'V', min: 0, max: 63, group: 'tou', slot: n, col: 'batt', managed: true, when: (v) => v.battMode === 'volt' }),
    f({ id: `tou${n}Soc`, reg: 165 + n, byte: 'lo', label: 'Batt', pl: 'Bateria', unit: '%', min: 0, max: 100, group: 'tou', slot: n, col: 'batt', managed: true, when: (v) => v.battMode !== 'volt' }),
  ]),

  // System Work Mode, page "Work Mode4"
  ...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d, i) => ({
    id: `tou${d}`, kind: 'bool', reg: 146, bit: i + 1, label: d, pl: ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'So', 'Nd'][i], group: 'tou',
  })),
  f({ id: 'invMaxExport', reg: 231, scale: 10, label: 'INV Max Export Power', pl: 'Maks. moc eksportu falownika', unit: 'W', group: 'work', readonly: true }),
  f({ id: 'maxImport', reg: 233, scale: 10, label: 'Max Inport Power', pl: 'Maks. moc poboru', unit: 'W', group: 'work', readonly: true }),
  // "Hard export control set" and "P …%Pmax": registers not identified.

  // Grid Setting: grid-code protection values. Shown, never written from
  // here: they are part of the installation's grid-code compliance, so they
  // change on site, not remotely.
  { id: 'gridMode', kind: 'enum', reg: 182, label: 'Grid Mode', pl: 'Kodeks sieciowy', group: 'grid', readonly: true, options: { 25: 'EN50549_1_Poland' } },
  { id: 'gridFreq', kind: 'enum', reg: 183, label: 'Grid Frequency', pl: 'Częstotliwość sieci', group: 'grid', readonly: true, options: { 0: '50HZ', 1: '60HZ' } },
  { id: 'phaseType', kind: 'enum', reg: 147, label: 'Phase Type', pl: 'Kolejność faz', group: 'grid', readonly: true, options: { 0: '0/120/240', 1: '0/240/120' } },
  { id: 'itSystem', kind: 'bool', reg: 236, bit: 0, label: 'IT system-neutral is not grounded', pl: 'Sieć IT (N nieuziemiony)', group: 'grid', readonly: true },
  f({ id: 'reconnectTime', reg: 180, label: 'Reconnection Time', pl: 'Czas ponownego połączenia', unit: 's', group: 'grid', readonly: true }),
  f({ id: 'reconnVMax', reg: 350, scale: 0.1, label: 'High voltage', pl: 'Ponowne połączenie: maks. napięcie', unit: 'V', group: 'grid', readonly: true }),
  // GbbOptimizer forces off-grid by raising this above the grid voltage
  // (260-270 V; the inverter disconnects at once) and restores it (196.5 V
  // on the owner's inverter) at the end of the time slot (owner, 2026-12-14).
  f({ id: 'reconnVMin', reg: 351, scale: 0.1, label: 'Low voltage', pl: 'Ponowne połączenie: min. napięcie', unit: 'V', group: 'grid', readonly: true,
    managed: true, unverified: 'reg 351 matches the 196.5 V the LCD shows; not yet read from an inverter',
    alert: (v) => v > 230 && 'offGridForced' }),
  f({ id: 'reconnFMax', reg: 352, scale: 0.01, label: 'High frequency', pl: 'Ponowne połączenie: maks. częstotliwość', unit: 'Hz', group: 'grid', readonly: true }),
  f({ id: 'reconnFMin', reg: 353, scale: 0.01, label: 'Low frequency', pl: 'Ponowne połączenie: min. częstotliwość', unit: 'Hz', group: 'grid', readonly: true }),
  f({ id: 'ovLong', reg: 362, scale: 0.1, label: 'Over voltage U>(10 min. running mean)', pl: 'Nadnapięcie (średnia 10 min)', unit: 'V', group: 'grid', readonly: true }),
  ...[['HV1', 354, 417], ['HV2', 355, 418], ['LV1', 356, 419], ['LV2', 357, 420]].flatMap(([n, r, d]) => [
    f({ id: `prot${n}`, reg: r, scale: 0.1, label: n, pl: n, unit: 'V', group: 'grid', readonly: true }),
    f({ id: `prot${n}T`, reg: d, scale: 0.01, unverified: 'the LCD shows 0.01 s steps, the protocol document says 0.1 s', label: `${n} t`, pl: `${n} czas`, unit: 's', group: 'grid', readonly: true }),
  ]),
  ...[['Hf1', 358, 421], ['Hf2', 359, 422], ['Lf1', 360, 423], ['Lf2', 361, 424]].flatMap(([n, r, d]) => [
    f({ id: `prot${n}`, reg: r, scale: 0.01, label: n, pl: n, unit: 'Hz', group: 'grid', readonly: true }),
    f({ id: `prot${n}T`, reg: d, scale: 0.01, unverified: 'the LCD shows 0.01 s steps, the protocol document says 0.1 s', label: `${n} t`, pl: `${n} czas`, unit: 's', group: 'grid', readonly: true }),
  ]),

  // Gen Port Use, page "PORT Set1"
  { id: 'genPortMode', kind: 'enum', reg: 133, label: 'Mode', pl: 'Funkcja portu GEN', group: 'gen',
    options: { 0: 'Generator Input', 1: 'SmartLoad Output', 2: 'Micro Inv Input' } },
  { id: 'acCoupleGrid', kind: 'bool', reg: 234, bit: 0, label: 'AC couple on grid side', pl: 'AC couple po stronie sieci', group: 'gen',
    unverified: 'register 234: bit 0 "AC couple enable", bit 1 "AC couple at load side"' },
  { id: 'acCoupleLoad', kind: 'bool', reg: 234, bit: 1, label: 'AC couple on load side', pl: 'AC couple po stronie odbiorów', group: 'gen',
    unverified: 'register 234: bit 0 "AC couple enable", bit 1 "AC couple at load side"' },
  { id: 'genToGrid', kind: 'bool', reg: 189, bit: 0, label: 'GEN connect to Grid input', pl: 'Generator na wejściu sieci', group: 'gen' },
  f({ id: 'acCoupleFrz', reg: 131, scale: 0.01, label: 'AC Couple Frz High', pl: 'AC couple: górna częstotliwość', unit: 'Hz', min: 50, max: 65, group: 'gen' }),
  f({ id: 'smartOffSoc', reg: 135, label: 'OFF', pl: 'Smart load: wyłącz przy', unit: '%', min: 0, max: 100, group: 'gen' }),
  f({ id: 'smartOnSoc', reg: 137, label: 'ON', pl: 'Smart load: włącz przy', unit: '%', min: 0, max: 100, group: 'gen' }),
  // Register 178 holds two-bit switches (write 11 enable, 10 disable, 0x
  // no action). GbbOptimizer writes the whole word when it changes peak
  // shaving, re-asserting every pair, so all of them count as managed.
  { id: 'miCutoff', kind: 'bool2', reg: 178, shift: 0, label: 'MI export to Grid cutoff', pl: 'Mikroinwertery: blokada eksportu', group: 'gen', managed: true },
  { id: 'genPeakShaveOn', kind: 'bool2', reg: 178, shift: 2, label: 'Gen peak-shaving', pl: 'Peak shaving z generatora', group: 'gen', managed: true },
  { id: 'onGridAlwaysOn', kind: 'bool2', reg: 178, shift: 6, label: 'On Grid always on', pl: 'Wyjście On Grid zawsze włączone', group: 'gen', managed: true },
  f({ id: 'genPeakShave', reg: 190, label: 'Gen peak-shaving power', pl: 'Peak shaving z generatora: moc', unit: 'W', min: 0, max: 65000, group: 'gen' }),

  // Advanced Function: shown, not written (installation-level settings).
  { id: 'arcFault', kind: 'bool', reg: 181, bit: 0, label: 'Solar Arc Fault ON', pl: 'Wykrywanie łuku PV', group: 'advanced', readonly: true },
  { id: 'drm', kind: 'bool2', reg: 178, shift: 12, label: 'DRM', pl: 'DRM', group: 'advanced', readonly: true },
  f({ id: 'ctRatio', reg: 347, label: 'CT Ratio', pl: 'Przekładnia CT', unit: ':1', group: 'advanced', readonly: true }),
  { id: 'upsDelay', kind: 'enum', reg: 209, label: 'UPS Delay', pl: 'Opóźnienie UPS', group: 'advanced', readonly: true, options: { 0: 'normal' } },
  { id: 'asymmetric', kind: 'bool', reg: 237, bit: 0, label: 'Asymmetric phase feeding', pl: 'Asymetryczne zasilanie faz', group: 'advanced', readonly: true,
    unverified: 'register 237 "Active unbalance load"' },
  { id: 'windDc1', kind: 'bool', reg: 310, bit: 0, label: 'DC 1 for WindTurbine', pl: 'DC1 dla turbiny wiatrowej', group: 'advanced', readonly: true },
  { id: 'windDc2', kind: 'bool', reg: 310, bit: 1, label: 'DC 2 for WindTurbine', pl: 'DC2 dla turbiny wiatrowej', group: 'advanced', readonly: true },
  ...Array.from({ length: 12 }, (_, i) => [
    f({ id: `windV${i + 1}`, reg: 311 + i, scale: 0.1, label: `V${i + 1}`, pl: `V${i + 1}`, unit: 'V', group: 'wind', readonly: true }),
    f({ id: `windI${i + 1}`, reg: 323 + i, scale: 0.1, label: `I${i + 1}`, pl: `I${i + 1}`, unit: 'A', group: 'wind', readonly: true }),
  ]).flat(),
  { id: 'parallel', kind: 'bool', reg: 336, bit: 0, label: 'Parallel', pl: 'Praca równoległa', group: 'advanced', readonly: true },
  { id: 'parallelMaster', kind: 'enum', reg: 336, shift: 1, mask: 1, label: 'Master/Slave', pl: 'Master/Slave', group: 'advanced', readonly: true, options: { 1: 'Master', 0: 'Slave' } },
  { id: 'parallelSn', kind: 'enum', reg: 336, shift: 10, mask: 0x3f, label: 'Modbus SN', pl: 'Modbus SN', group: 'advanced', readonly: true, options: {} },
  { id: 'exMeter', kind: 'bool', reg: 344, bit: 0, label: 'Ex_Meter For CT', pl: 'Licznik zamiast CT', group: 'advanced', readonly: true },
  { id: 'gridTieMeter2', kind: 'bool', reg: 344, bit: 1, label: 'Grid Tie Meter2', pl: 'Drugi licznik (grid tie)', group: 'advanced', readonly: true },
  { id: 'meterSelect', kind: 'enum', reg: 345, label: 'Meter Select', pl: 'Typ licznika', group: 'advanced', readonly: true,
    options: { 0: 'No Meter', 1: 'Eastron', 2: 'CHNT', 3: 'Smart.TX', 4: 'Deye-3P', 5: 'AccuEnergy' } },
];

// ---- live values (read-only) ----------------------------------------------

export const u32 = (reg, scale, hi) => ({ kind: 'u32', reg, scale, ...(hi === undefined ? {} : { hi }) });
export const LIVE_LV3 = {
  runState: { reg: 500, kind: 'enum', options: { 0: 'Standby', 1: 'Self-test', 2: 'Normal', 3: 'Alarm', 4: 'Fault' } },
  pv1V: f({ reg: 676, scale: 0.1, unit: 'V' }), pv1I: f({ reg: 677, scale: 0.1, unit: 'A' }), pv1P: f({ reg: 672, unit: 'W' }),
  pv2V: f({ reg: 678, scale: 0.1, unit: 'V' }), pv2I: f({ reg: 679, scale: 0.1, unit: 'A' }), pv2P: f({ reg: 673, unit: 'W' }),
  pvToday: f({ reg: 529, scale: 0.1, unit: ' KWH' }), pvTotal: { ...u32(534, 0.1), unit: ' KWH' },
  battSoc: f({ reg: 588, unit: '%' }), battV: f({ reg: 587, scale: 0.01, unit: 'V' }),
  battI: f({ reg: 591, scale: 0.01, signed: true, unit: ' A' }), battP: f({ reg: 590, signed: true, unit: 'W' }),
  battTemp: f({ reg: 586, scale: 0.1, offset: 1000, unit: 'C' }),
  gridP: f({ reg: 625, signed: true, unit: 'W' }), gridHz: f({ reg: 609, scale: 0.01, unit: 'Hz' }),
  ct1: f({ reg: 616, signed: true, unit: 'W' }), ct2: f({ reg: 617, signed: true, unit: 'W' }), ct3: f({ reg: 618, signed: true, unit: 'W' }),
  ld1: f({ reg: 604, signed: true, unit: 'W' }), ld2: f({ reg: 605, signed: true, unit: 'W' }), ld3: f({ reg: 606, signed: true, unit: 'W' }),
  gridV1: f({ reg: 598, scale: 0.1, unit: 'V' }), gridV2: f({ reg: 599, scale: 0.1, unit: 'V' }), gridV3: f({ reg: 600, scale: 0.1, unit: 'V' }),
  buyToday: f({ reg: 520, scale: 0.1, unit: ' KWH' }), buyTotal: { ...u32(522, 0.1), unit: ' KWH' },
  sellToday: f({ reg: 521, scale: 0.1, unit: ' KWH' }), sellTotal: { ...u32(524, 0.1), unit: ' KWH' },
  loadP: f({ reg: 653, signed: true, unit: 'W' }), loadToday: f({ reg: 526, scale: 0.1, unit: ' KWH' }), loadTotal: { ...u32(527, 0.1), unit: ' KWH' },
  loadV1: f({ reg: 644, scale: 0.1, unit: 'V' }), loadV2: f({ reg: 645, scale: 0.1, unit: 'V' }), loadV3: f({ reg: 646, scale: 0.1, unit: 'V' }),
  loadP1: f({ reg: 650, signed: true, unit: 'W' }), loadP2: f({ reg: 651, signed: true, unit: 'W' }), loadP3: f({ reg: 652, signed: true, unit: 'W' }),
  battToday: f({ reg: 514, scale: 0.1, unit: ' KWH' }), battDisToday: f({ reg: 515, scale: 0.1, unit: ' KWH' }),
  // Detail screen (the ON/OFF button on the home screen).
  gridIntP: f({ reg: 607, signed: true, unit: 'W' }),
  gridI1: f({ reg: 610, scale: 0.01, signed: true, unit: 'A' }), gridI2: f({ reg: 611, scale: 0.01, signed: true, unit: 'A' }), gridI3: f({ reg: 612, scale: 0.01, signed: true, unit: 'A' }),
  invV1: f({ reg: 627, scale: 0.1, unit: 'V' }), invV2: f({ reg: 628, scale: 0.1, unit: 'V' }), invV3: f({ reg: 629, scale: 0.1, unit: 'V' }),
  invI1: f({ reg: 630, scale: 0.01, signed: true, unit: 'A' }), invI2: f({ reg: 631, scale: 0.01, signed: true, unit: 'A' }), invI3: f({ reg: 632, scale: 0.01, signed: true, unit: 'A' }),
  invP1: f({ reg: 633, signed: true, unit: 'W' }), invP2: f({ reg: 634, signed: true, unit: 'W' }), invP3: f({ reg: 635, signed: true, unit: 'W' }),
  invP: f({ reg: 636, signed: true, unit: 'W' }), invHz: f({ reg: 638, scale: 0.01, unit: 'Hz' }),
  acTemp: f({ reg: 541, scale: 0.1, offset: 1000, unit: 'C' }),
};

// The active model's fields. profiles.js refills these in place when the
// connected inverter is identified, so importers keep the same objects.
export const SETTINGS = [...SETTINGS_LV3];
export const LIVE = { ...LIVE_LV3 };

export const IDENTITY = {
  deviceType: { reg: 0 },
  serial: { regs: [3, 4, 5, 6, 7], decode: (r) => [3, 4, 5, 6, 7].map((a) => (r[a] === undefined ? '' : String.fromCharCode(r[a] >> 8, r[a] & 0xff))).join('').replace(/\0/g, '') },
};

export const GROUPS = {
  battery: { pl: 'Bateria', en: 'Battery' },
  charge: { pl: 'Ładowanie z sieci i generatora', en: 'Grid and generator charging' },
  basic: { pl: 'Ustawienia podstawowe', en: 'Basic settings' },
  work: { pl: 'Tryb pracy', en: 'Work mode' },
  tou: { pl: 'Harmonogram (Time of Use)', en: 'Time of Use' },
  grid: { pl: 'Sieć — kodeks sieciowy (podgląd)', en: 'Grid code (view only)' },
  gen: { pl: 'Port GEN', en: 'Gen port' },
  advanced: { pl: 'Funkcje zaawansowane (podgląd)', en: 'Advanced functions (view only)' },
  wind: { pl: 'Krzywa turbiny wiatrowej (podgląd)', en: 'Wind turbine curve (view only)' },
};

export { s16 };
