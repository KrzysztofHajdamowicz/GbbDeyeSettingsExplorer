// Factory view: mimics the Deye LV three-phase LCD (home screen, the four
// info screens, System Setup and its paged settings screens) after photos
// of the owner's inverter, 2026-12-14. Editing happens in place; a page's
// ✓ writes that page's changes, ✗ drops them and goes back.

import { state, t, h, byId, value, current, isDirty, errorOf, setEdit, revert, save, visible, live, liveNum, serial } from '../app.js';
import { format } from '../codec.js';
import { control } from './modern.js';

const lcd = { screen: 'home', page: 0 };
let editing = null; // setting id whose box is open for typing

const go = (screen, page = 0) => { lcd.screen = screen; lcd.page = page; editing = null; rerender(); };
let rerender = () => {};

// ---- widgets ------------------------------------------------------------

function box(id, opts = {}) {
  const s = byId[id];
  if (!s) return h('span', { class: 'lbox na' }, opts.text ?? '—');
  if (!visible(s) && s.when) return h('span', { class: 'lbox na' }, '—');
  const v = value(id);
  const cls = 'lbox' + (isDirty(id) ? ' dirty' : '') + (errorOf(id) ? ' bad' : '') + (s.readonly ? ' ro' : '');
  if (editing === id) {
    const done = (el) => { editing = null; setEdit(id, el.value); };
    const inp = s.kind === 'enum' || s.kind === 'choice' || s.kind === 'time'
      ? control(s, { class: 'lin' })
      : h('input', { class: 'lin', type: 'number', step: s.step ?? s.scale ?? 1, value: v ?? '', onkeydown: (e) => { if (e.key === 'Enter') done(e.target); if (e.key === 'Escape') { editing = null; rerender(); } }, onblur: (e) => done(e.target) });
    queueMicrotask(() => inp.focus?.());
    return h('span', { class: cls }, inp);
  }
  const text = opts.raw ? String(v ?? '—') : format(s, v);
  return h('button', {
    class: cls, 'data-id': id, title: tip(s),
    disabled: current(id) === undefined || state.busy,
    onclick: s.readonly ? null : () => { editing = id; rerender(); },
  }, text);
}

function tip(s) {
  const parts = [`reg ${(s.regs || [s.reg]).join('+')}`];
  if (s.readonly) parts.push(state.lang === 'pl' ? 'tylko odczyt' : 'read only');
  if (s.managed) parts.push(t('managedHint'));
  const alert = s.alert && value(s.id) !== undefined && s.alert(value(s.id));
  if (alert) parts.push('⚠ ' + t(alert));
  if (s.unverified) parts.push(`${t('unverifiedHint')}: ${s.unverified}`);
  if (isDirty(s.id)) parts.push(`${state.lang === 'pl' ? 'było' : 'was'} ${format(s, current(s.id))}`);
  return parts.join('\n');
}

function check(id, label, opts = {}) {
  const s = byId[id];
  const on = s ? Boolean(opts.eq !== undefined ? value(id) === opts.eq : value(id)) : false;
  const usable = s && !s.readonly && current(id) !== undefined && !state.busy;
  return h('span', { class: 'lchk' + (opts.radio ? ' radio' : '') + (opts.span ? ` span${opts.span}` : '') + (s && isDirty(id) ? ' dirty' : '') + (s ? '' : ' na') },
    h('button', {
      class: 'mark' + (on ? ' on' : ''), 'data-id': s ? id : null, disabled: !usable, title: s ? tip(s) : (state.lang === 'pl' ? 'rejestr nieznany' : 'register unknown'),
      onclick: () => setEdit(id, opts.eq !== undefined ? opts.eq : !on),
    }), label ? h('span', null, label) : null);
}

const radio = (id, opt, label) => check(id, label ?? byId[id].options[opt], { eq: byId[id].kind === 'enum' ? Number(opt) : opt, radio: true });
const lbl = (text, cls = '') => h('span', { class: 'lt ' + cls }, text);
const na = (text) => h('span', { class: 'lbox na', title: state.lang === 'pl' ? 'rejestr nieznany' : 'register unknown' }, text ?? '—');
const grid = (cols, ...cells) => h('div', { class: 'lgrid', style: `grid-template-columns:${cols}` }, cells);
// Same, with tighter rows for the screens that hold eight or nine of them.
const dense = (cols, ...cells) => h('div', { class: 'lgrid dense', style: `grid-template-columns:${cols}` }, cells);
const pctOrV = (pctId, vId) => (value('battMode') === 'volt' ? vId : pctId);

// ---- settings pages -------------------------------------------------------

const PAGES = {
  battery: { title: 'Battery Setting', tag: 'Batt\nset', pages: [
    () => grid('1.1fr 1.3fr 0.9fr',
      lbl('Batt Mode'), lbl(''), lbl(''),
      radio('battMode', 'lithium'), lbl('Batt Capacity'), box('battCapacity'),
      radio('battMode', 'volt'), lbl('Max A Charge'), box('maxCharge'),
      radio('battMode', 'pct'), lbl('Max A Discharge'), box('maxDischarge'),
      radio('battMode', 'none'), check('activateBatt', 'Activate Battery'), lbl(''),
      lbl(''), check('genForce', 'Gen Force'), lbl('')),
    () => grid('0.6fr 1fr 1fr',
      lbl('Start'), box(pctOrV('genStartSoc', 'genStartV')), box(pctOrV('gridStartSoc', 'gridStartV')),
      lbl('A'), box('genChargeA'), box('gridChargeA'),
      lbl(''), check('genCharge', 'Gen Charge'), check('gridCharge', 'Grid Charge'),
      lbl(''), check('genSignal', 'Gen Signal'), check('gridSignal', 'Grid Signal'),
      lbl('Gen Max Run Time', 'span2'), box('genMaxRun'),
      lbl('Gen Down Time', 'span2'), box('genDown')),
    () => grid('1fr 1.2fr 1fr',
      lbl('Lithium Mode'), box('lithiumMode', { raw: true }), lbl(byId.lithiumMode.lcd[value('lithiumMode')] ?? (byId.lithiumMode.options[value('lithiumMode')] ?? '').replace(/^\d+ · /, ''), 'sm'),
      lbl('Shutdown'), box(pctOrV('shutdownSoc', 'shutdownV')), lbl(''),
      lbl('Low Batt'), box(pctOrV('lowBattSoc', 'lowBattV')), lbl(''),
      lbl('Restart'), box(pctOrV('restartSoc', 'restartV')), lbl('')),
  ] },
  work: { title: 'System Work Mode', tag: 'Work\nMode', pages: [
    () => grid('1.5fr 0.9fr 1.2fr',
      radio('limitMode', 0), box('maxSolar'), lbl('Max Solar Power'),
      radio('limitMode', 1), check('solarSell', 'Solar Sell'), lbl(''),
      radio('limitMode', 2), check('solarSell', 'Solar Sell'), lbl(''),
      h('span', { class: 'lpair' }, lbl('Max Sell Power'), box('maxSell', { raw: true })), lbl('Zero-export Power'), box('zeroExport', { raw: true }),
      lbl('Energy pattern'), check('energyPriority', 'Batt First', { eq: 0 }), check('energyPriority', 'Load First', { eq: 1 }),
      check('gridPeakShaveOn', 'Grid Peak Shaving'), box('gridPeakShave'), lbl('Power')),
    () => touPage(),
    () => h('div', { class: 'lmissing' }, state.lang === 'pl' ? 'Brak zdjęcia ekranu Work Mode3.' : 'No photo of the Work Mode3 screen yet.'),
    () => h('div', null,
      grid('repeat(7, 1fr)', ...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => h('span', { class: 'lday' }, lbl(d), check('tou' + d)))),
      h('p', { class: 'lt' }, `INV Max Export Power : ${format(byId.invMaxExport, value('invMaxExport'))}`),
      h('p', { class: 'lt' }, `Max Inport Power : ${format(byId.maxImport, value('maxImport'))}`),
      grid('1fr 1fr', check('hardExport', 'Hard export control set'), lbl(''), lbl('P'), na('—'))),
  ] },
  grid: { title: 'Grid Setting', tag: 'Grid\nSet', titles: ['Grid code selection', 'Connect', 'IP protection', 'F(W)', 'P(U)Q(U)', 'Q(P)PF(P)', 'LVRT'], pages: [
    () => grid('0.95fr 1.25fr 1fr',
      lbl('Grid Mode'), box('gridMode'), lbl(value('gridMode') !== undefined ? `${value('gridMode')}/37` : ''),
      lbl('Grid Frequency'), radio('gridFreq', 0), lbl('Phase Type'),
      lbl(''), radio('gridFreq', 1), radio('phaseType', 0),
      lbl(''), lbl(''), radio('phaseType', 1),
      lbl('Grid Level'), na('LN:230VAC LL:400VAC'), lbl(''),
      check('itSystem', 'IT system-neutral is not grounded', { span: 3 })),
    () => grid('1.2fr 1fr 1.2fr 1fr',
      lbl('Normal connect'), lbl(''), lbl('Normal Ramp rate'), na(),
      lbl('Reconnect after trip'), lbl(''), lbl('Reconnect Ramp rate'), na(),
      lbl('Low frequency'), box('reconnFMin'), lbl('High frequency'), box('reconnFMax'),
      lbl('Low voltage'), box('reconnVMin'), lbl('High voltage'), box('reconnVMax'),
      lbl('Reconnection Time'), box('reconnectTime'), lbl('cosphi'), na()),
    () => grid('0.4fr 1fr 1fr 0.4fr 1fr 1fr',
      lbl('Over voltage U>(10 min. running mean)', 'span5'), box('ovLong'),
      lbl('HV3'), na(), lbl(''), lbl('Hf3'), na(), lbl(''),
      lbl('HV2'), box('protHV2'), box('protHV2T'), lbl('Hf2'), box('protHf2'), box('protHf2T'),
      lbl('HV1'), box('protHV1'), box('protHV1T'), lbl('Hf1'), box('protHf1'), box('protHf1T'),
      lbl('LV1'), box('protLV1'), box('protLV1T'), lbl('Lf1'), box('protLf1'), box('protLf1T'),
      lbl('LV2'), box('protLV2'), box('protLV2T'), lbl('Lf2'), box('protLf2'), box('protLf2T')),
    () => notMapped(), () => notMapped(), () => notMapped(), () => notMapped(),
  ] },
  basic: { title: 'Basic Setting', tag: 'Basic\nSet', pages: [
    () => grid('1fr 1fr 1fr',
      check('timeSync', 'Time Syncs'), check('beep', 'Beep'), check('autoDim', 'Auto Dim'),
      lbl('Year', 'c'), lbl('Month', 'c'), lbl('Day', 'c'),
      box('year', { raw: true }), box('month', { raw: true }), box('day', { raw: true }),
      lbl(''), lbl('Hour', 'c'), lbl('Minute', 'c'),
      check('clock24', '24-Hour'), box('hour', { raw: true }), box('minute', { raw: true }),
      check('factoryReset', 'Factory Reset'), check('lockOut', 'Lock out all changes'), lbl('')),
    () => h('div', { class: 'lcenter' }, lbl('Language Select'), na('English'), lbl('Up and down select language')),
  ] },
  gen: { title: 'Gen Port Use', tag: 'PORT\nSet', pages: [
    () => dense('1fr 0.95fr 0.35fr 0.75fr',
      lbl('Mode'), check('acCoupleGrid', 'AC couple on grid side', { span: 3 }),
      radio('genPortMode', 0), check('acCoupleLoad', 'AC couple on load side', { span: 3 }),
      lbl('Rated Power', 'sm'), check('genToGrid', 'GEN connect to Grid input', { span: 3 }),
      na('—'), lbl(''), lbl(''), lbl(''),
      radio('genPortMode', 1), check('onGridAlwaysOn', 'On Grid always on', { span: 3 }),
      lbl(''), lbl('AC Couple Frz High', 'sm'), lbl(''), lbl(''),
      lbl(''), box('acCoupleFrz'), lbl('OFF', 'r'), box('smartOffSoc'),
      radio('genPortMode', 2), lbl(''), lbl('ON', 'r'), box('smartOnSoc'),
      check('miCutoff', 'MI export to Grid cutoff', { span: 3 }), lbl('')),
  ] },
  advanced: { title: 'Advanced Function', tag: 'Func\nSet', pages: [
    () => grid('1.15fr 0.8fr 0.55fr',
      check('arcFault', 'Solar Arc Fault ON'), check('genPeakShaveOn', 'Gen peak-shaving'), lbl(''),
      check('clearArc', 'Clear Arc_Fault'), check('gridVarComp', 'Grid Var Comp'), lbl(''),
      check('selfcheck', 'System selfcheck'), box('ctRatio'), lbl('CT Ratio'),
      check('drm', 'DRM'), box('upsDelay'), lbl('UPS Delay'),
      check('neBond', 'Neutral to earth bonding'), check('bmsErrStop', 'BMS_Err_Stop'), lbl(''),
      check('asymmetric', 'Asymmetric phase feeding'), check('ceiReport', 'CEI Report'), lbl('')),
    () => h('div', null, grid('1fr 1fr', check('windDc1', 'DC 1 for WindTurbine'), check('windDc2', 'DC 2 for WindTurbine')),
      grid('0.3fr 1fr 1fr 0.3fr 1fr 1fr', ...[1, 2, 3, 4, 5, 6].flatMap((i) => [lbl('V' + i), box('windV' + i), box('windI' + i), lbl('V' + (i + 6)), box('windV' + (i + 6)), box('windI' + (i + 6))]))),
    () => grid('1fr 1fr 1fr',
      check('parallel', 'Parallel'), lbl('Modbus SN', 'c'), lbl('Baud Rate', 'c'),
      radio('parallelMaster', 1), box('parallelSn', { raw: true }), na('9600'),
      radio('parallelMaster', 0), lbl(''), lbl(''),
      check('exMeter', 'Ex_Meter For CT'), check('gridTieMeter2', 'Grid Tie Meter2'), lbl(''),
      check('lowNoise', 'Low_Noise'), check('mpptScan', 'MPPT_Scan'), lbl(''),
      lbl('Meter Select'), box('meterSelect'), lbl('')),
    () => h('div', { class: 'lmissing' }, state.lang === 'pl' ? 'CT Check uruchamia test na falowniku. Tej akcji aplikacja nie wykonuje zdalnie.' : 'CT Check starts a test on the inverter. The app does not run it remotely.'),
  ] },
  device: { title: 'Device Info.', tag: 'Device\nInfo', pages: [() => h('div', { class: 'lcenter' },
    lbl(`SN: ${serial() || '—'}`), lbl(`Type: 0x${(state.raw[0] ?? 0).toString(16).padStart(4, '0').toUpperCase()}`),
    lbl(`Modbus: ${state.raw[1] ?? '—'}`))] },
};

function notMapped() {
  return h('div', { class: 'lmissing' }, state.lang === 'pl'
    ? 'Ten ekran jest na zdjęciach, ale jego rejestrów jeszcze nie zmapowałem. Parametry kodeksu sieciowego aplikacja tylko wyświetla.'
    : 'This screen is photographed but its registers are not mapped yet. Grid-code parameters are display-only in this app.');
}

function genericPage(group) {
  const rows = Object.values(byId).filter((s) => s.group === group && visible(s));
  return h('div', null,
    h('p', { class: 'lnote' }, t('lcdMissing')),
    grid('1.4fr 1fr', ...rows.flatMap((s) => (s.kind === 'bool' || s.kind === 'bool2' ? [check(s.id, s.label), lbl('')] : [lbl(s.label), s.kind === 'enum' ? h('span', { class: 'lbox' }, control(s, { class: 'lin' })) : box(s.id)]))));
}

function touPage() {
  const rows = [1, 2, 3, 4, 5, 6].map((n) => {
    const until = value(`tou${(n % 6) + 1}Time`);
    return [check(`tou${n}Grid`), check(`tou${n}Gen`), check(`tou${n}Sell`), box(`tou${n}Time`), h('span', { class: 'lbox ro' }, until ?? '—'),
      box(`tou${n}Power`, { raw: true }), box(value('battMode') === 'volt' ? `tou${n}Volt` : `tou${n}Soc`)];
  });
  return h('div', { class: 'ltou' },
    grid('0.6fr 0.6fr 0.6fr 1fr 1fr 1fr 1fr',
      lbl('Grid\nCharge', 'sm'), lbl('Gen', 'sm'), lbl('Sell', 'sm'), h('span', { class: 'lt span2 c' }, check('touEnable', 'Time Of Use'), ' Time'), lbl('power', 'c'), lbl('Batt', 'c'),
      ...rows.flat()));
}

// ---- screens --------------------------------------------------------------

function settingsScreen(key) {
  const def = PAGES[key];
  const n = def.pages.length;
  const p = Math.min(lcd.page, n - 1);
  const content = def.pages[p]();
  // Every widget that shows a setting carries its id in data-id; ✓ and ✗ act on those.
  const dirty = [...new Set([...content.querySelectorAll('[data-id]')].map((e) => e.dataset.id))].filter((id) => isDirty(id));
  const title = def.titles ? `${def.title}/${def.titles[p]}` : def.title;
  return h('div', { class: 'lscreen page' },
    h('div', { class: 'ltitle' }, title),
    h('div', { class: 'lbody' }, content),
    h('div', { class: 'lnav' },
      h('div', { class: 'lnav-pg' },
        h('button', { class: 'larrow up', disabled: p === 0, onclick: () => go(key, p - 1), 'aria-label': 'Up' }),
        h('span', null, def.tag + (n > 1 ? p + 1 : '')),
        h('button', { class: 'larrow down', disabled: p >= n - 1, onclick: () => go(key, p + 1), 'aria-label': 'Down' })),
      h('div', { class: 'lnav-ok' },
        h('button', { class: 'lx', 'aria-label': t('cancel'), onclick: () => { revert(dirty); go('setup'); } }),
        h('button', { class: 'lok' + (dirty.length ? ' armed' : ''), 'aria-label': t('save'), disabled: !dirty.length || state.busy, onclick: () => save(dirty) }))));
}

function setupScreen() {
  const tile = (key, text, cls) => h('button', { class: 'ltile ' + (cls || ''), onclick: () => go(key) }, text);
  return h('div', { class: 'lscreen' },
    h('div', { class: 'ltitle' }, 'System Setup'),
    h('div', { class: 'lsetup' },
      tile('battery', 'Battery\nSetting', 'tall'), tile('work', 'System Work Mode', 'wide'),
      tile('grid', 'Grid Setting'), tile('gen', 'Gen Port\nUse'),
      tile('basic', 'Basic\nSetting'), tile('advanced', 'Advanced\nFunction'), tile('device', 'Device Info.')));
}

const ICONS = {
  pv: '<circle cx="18" cy="14" r="7" fill="none" stroke="currentColor" stroke-width="3"/><path d="M18 2v4M6 14H2M9 5l3 3M27 5l-3 3" stroke="currentColor" stroke-width="2"/><path d="M14 22h34l6 18H8z" fill="currentColor"/><path d="M20 22l-2 18M30 22v18M40 22l2 18M11 31h40" stroke="#fff" stroke-width="2"/><path d="M30 40v6M22 47h16" stroke="currentColor" stroke-width="3"/>',
  grid: '<path d="M30 2l-10 46h4l6-28 6 28h4zM14 12h32M18 20h24M22 12l16 8M38 12l-16 8" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M4 18c6-4 12-4 14-6M56 18c-6-4-12-4-14-6" fill="none" stroke="currentColor" stroke-width="1"/>',
  batt: '<rect x="6" y="14" width="44" height="24" rx="3" fill="none" stroke="currentColor" stroke-width="3"/><rect x="50" y="21" width="4" height="10" fill="currentColor"/><path d="M30 17l-10 11h8l-4 8 12-12h-8z" fill="currentColor"/>',
  load: '<path d="M4 26L30 4l26 22h-6v20H10V26z" fill="currentColor"/><rect x="38" y="6" width="6" height="12" fill="currentColor"/><rect x="22" y="30" width="6" height="10" fill="#fff"/><rect x="31" y="30" width="6" height="10" fill="#fff"/>',
};

// signed: show the sign (the load goes negative when AC-coupled inverters
// feed back through the load port; the LCD then shows 0.00, the register does not).
function gauge(key, icon, valueKw, max, extra, onclick, signed = false) {
  const frac = Math.max(0, Math.min(1, Math.abs(valueKw ?? 0) / max));
  const r = 40, c = 2 * Math.PI * r, arc = c * 0.75;
  return h('button', { class: `lgauge ${key}`, onclick },
    svg(`<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="${r}" fill="none" stroke="#3a2a28" stroke-width="7" stroke-dasharray="${arc} ${c}" transform="rotate(135 50 50)"/>
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="#6fdc3c" stroke-width="7" stroke-dasharray="${arc * frac} ${c}" transform="rotate(135 50 50)"/>
      <g transform="translate(20 22)" color="#2b2523">${ICONS[icon]}</g></svg>`),
    extra ? h('span', { class: 'lsoc' }, extra) : null,
    h('span', { class: 'lscale' }, h('i', null, '0'), h('b', null, valueKw === undefined ? '—' : (signed ? valueKw : Math.abs(valueKw)).toFixed(2)), h('i', null, String(max))),
    h('span', { class: 'lkw' }, 'KW'));
}

function svg(markup) {
  const d = document.createElement('span');
  d.className = 'lsvg';
  d.innerHTML = markup;
  return d;
}

// Wires of the home screen, each drawn from its source towards where power
// goes when the reading is positive: PV, battery (discharge) and grid (buy)
// towards the inverter in the middle, the inverter towards the load (a
// negative load, AC-coupled inverters exporting, runs back to the inverter).
const FLOW_PATHS = { pv: 'M33 17H39V31H44', batt: 'M33 47H39V36H44', grid: 'M67 17H60V31H56', load: 'M56 36H60V47H66' };

// Dots running along a wire in the direction power flows (styles.css
// .ldots): hidden below 30 W, faster as the power nears the gauge's maximum.
// Same elements on every refresh, so the 1 s re-render keeps them moving.
function flowDots(key, kw, max) {
  const idle = kw === undefined || Math.abs(kw) < 0.03;
  const frac = idle ? 0 : Math.abs(kw) / max;
  const cls = idle ? 'idle' : `${kw > 0 ? 'fwd' : 'rev'} ${frac < 0.1 ? 's1' : frac < 0.4 ? 's2' : 's3'}`;
  return `<path class="ldots ${cls}" d="${FLOW_PATHS[key]}"/>`;
}

function homeScreen() {
  const kw = (k) => { const v = liveNum(k); return v === undefined ? undefined : v / 1000; };
  const pv = liveNum('pv1P') === undefined ? undefined : ((liveNum('pv1P') || 0) + (liveNum('pv2P') || 0)) / 1000;
  const y = value('year'), mo = value('month'), d = value('day'), hr = value('hour'), mi = value('minute');
  const when = y === undefined ? '--/--/---- --:--' : `${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}/${y} ${String(hr).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
  const on = state.raw[500] === 2 || state.raw[500] === undefined;
  return h('div', { class: 'lscreen home' },
    h('div', { class: 'lhead' }, h('span', null, when), h('button', { class: 'lgear', onclick: () => go('setup'), 'aria-label': 'System Setup' }, '⚙')),
    svg(`<svg class="lflow" viewBox="0 0 100 60" preserveAspectRatio="none"><g fill="none" stroke="#333" stroke-width="0.5" stroke-dasharray="1 1">
      ${Object.values(FLOW_PATHS).map((d) => `<path d="${d}"/>`).join('')}</g>
      ${flowDots('pv', pv, 26)}${flowDots('batt', kw('battP'), 20)}${flowDots('grid', kw('gridP'), 20)}${flowDots('load', kw('loadP'), 20)}</svg>`),
    gauge('pv', 'pv', pv, 26, null, () => go('solar')),
    gauge('grid', 'grid', kw('gridP'), 20, null, () => go('gridinfo')),
    gauge('batt', 'batt', kw('battP'), 20, live('battSoc'), () => go('battinfo')),
    gauge('load', 'load', kw('loadP'), 20, null, () => go('loadinfo'), true),
    h('button', { class: 'lon' + (on ? '' : ' off'), onclick: () => go('detail'), 'aria-label': state.lang === 'pl' ? 'Szczegóły' : 'Details' }, on ? 'ON' : 'OFF'));
}

// The LCD's detail screen behind the ON/OFF button: per-phase load, grid
// (LD = inverter-side CT, HM = external meter CT), inverter output, battery, PV.
function detailScreen() {
  const n = (key, digits, unit) => { const v = liveNum(key); return v === undefined ? '—' : `${v.toFixed(digits)}${unit}`; };
  const row = (...cells) => cells.map((c) => (typeof c === 'string' ? lbl(c) : c));
  const panel = (cls, title, top, rows) => h('div', { class: 'ldpanel ' + cls }, h('div', { class: 'ldtop' }, top), h('div', { class: 'ldrows' }, rows), h('div', { class: 'ldbar' }, title));
  const phases = (f) => [1, 2, 3].flatMap(f);
  const pv = (i) => `M${i}:${n(`pv${i}P`, 0, '') === '—' ? '—' : ((liveNum(`pv${i}P`) || 0) / 1000).toFixed(2)}kW/ ${n(`pv${i}V`, 0, 'V')}/ ${n(`pv${i}I`, 1, 'A')}`;
  return h('div', { class: 'lscreen detail', onclick: () => go('home') },
    h('div', { class: 'ldleft' },
      panel('load', 'Load', lbl(n('loadP', 0, ' W'), 'c'), phases((i) => row(n(`loadV${i}`, 0, 'V'), lbl(n(`loadP${i}`, 0, 'W'), 'r')))),
      panel('batt', 'Battery', lbl(n('battP', 0, 'W'), 'c'), [
        lbl(`SOC: ${n('battSoc', 0, '%')}`), lbl(`BAT_V:${n('battV', 2, ' V')}`),
        h('span', { class: 'lt' }, `${n('battI', 2, ' A')}/`, na()), lbl(n('battTemp', 1, ' C'))])),
    panel('grid', 'Grid', [lbl(n('gridIntP', 0, ' W'), 'c'), lbl(n('gridHz', 1, ' Hz'), 'c')], [
      ...phases((i) => row(n(`gridV${i}`, 0, 'V'), lbl(n(`gridI${i}`, 1, 'A'), 'r'))),
      lbl('HM:', 'c'), lbl('LD:', 'c'),
      ...phases((i) => [lbl(n(`ct${i}`, 0, 'W'), 'c'), lbl(n(`ld${i}`, 0, 'W'), 'c')])]),
    panel('inv', 'Inverter', [lbl(n('invP', 0, ' W'), 'c'), lbl(n('invHz', 1, ' Hz'), 'c')], [
      ...phases((i) => row(n(`invV${i}`, 0, 'V'), lbl(n(`invI${i}`, 1, 'A'), 'r'))),
      lbl('INV_P:'), lbl(''),
      lbl(n('invP1', 0, 'W')), lbl(''),
      lbl(n('invP2', 0, 'W')), lbl('AC_T:', 'c'),
      lbl(n('invP3', 0, 'W')), lbl(n('acTemp', 1, 'C'), 'c')]),
    panel('pv', 'PV', null, [lbl(pv(1)), lbl(pv(2))]));
}

function infoScreen(title, body) {
  return h('div', { class: 'lscreen info' }, h('div', { class: 'ltitle' }, title), h('div', { class: 'linfo' }, body), h('span', { class: 'lenergy' }, 'Energy'));
}

const SCREENS = {
  home: homeScreen,
  detail: detailScreen,
  setup: setupScreen,
  solar: () => infoScreen('Solar', [
    grid('1fr 1fr 1fr', lbl(`PV1-V: ${live('pv1V')}`), lbl(`PV1-I: ${live('pv1I')}`), lbl(`PV1-P: ${live('pv1P')}`),
      lbl(`PV2-V: ${live('pv2V')}`), lbl(`PV2-I: ${live('pv2I')}`), lbl(`PV2-P: ${live('pv2P')}`)),
    h('div', { class: 'lfoot' }, lbl(`Power: ${(liveNum('pv1P') || 0) + (liveNum('pv2P') || 0)}W`), h('span', null, lbl(`Today=${live('pvToday')}`), lbl(`Total =${live('pvTotal')}`)))]),
  battinfo: () => infoScreen('Batt', h('div', { class: 'lcol' },
    lbl((liveNum('battP') ?? 0) >= 0 ? 'Discharge' : 'Charge'), lbl(`SOC: ${live('battSoc')}`), lbl(`U:${live('battV')}`), lbl(live('battI')),
    lbl(`Power: ${Math.abs(liveNum('battP') ?? 0)}W`), lbl(`Temp:${live('battTemp')}`))),
  gridinfo: () => infoScreen('Grid', grid('1.2fr 1.2fr 1.8fr',
    lbl((liveNum('gridP') ?? 0) >= 0 ? 'BUY' : 'SELL', 'c'), lbl(''), lbl('BUY', 'c'),
    lbl(`${Math.abs(liveNum('gridP') ?? 0)}W`, 'c'), lbl(''), lbl(`Today=${live('buyToday')}`),
    lbl(live('gridHz'), 'c'), lbl(''), lbl(`Total =${live('buyTotal')}`),
    lbl(''), lbl(''), lbl('SELL', 'c'),
    lbl(`CT1: ${live('ct1')}`), lbl(`LD1: ${live('ld1')}`), lbl(`Today=${live('sellToday')}`),
    lbl(`CT2: ${live('ct2')}`), lbl(`LD2: ${live('ld2')}`), lbl(`Total =${live('sellTotal')}`),
    lbl(`CT3: ${live('ct3')}`), lbl(`LD3: ${live('ld3')}`), lbl(''),
    lbl(`L1:${live('gridV1')}`), lbl(`L2:${live('gridV2')}`), lbl(`L3:${live('gridV3')}`))),
  loadinfo: () => infoScreen('Load', grid('1fr 1fr',
    lbl(`Power:${live('loadP')}`), lbl(`Today=${live('loadToday')}`), lbl(''), lbl(`Total =${live('loadTotal')}`),
    lbl(`L1:${live('loadV1')}`), lbl(`P1: ${live('loadP1')}`), lbl(`L2:${live('loadV2')}`), lbl(`P2: ${live('loadP2')}`),
    lbl(`L3:${live('loadV3')}`), lbl(`P3: ${live('loadP3')}`))),
};

// LIVE keys each read-only screen shows; app.js re-reads only these every second.
const POLL = {
  home: ['runState', 'pv1P', 'pv2P', 'gridP', 'battP', 'battSoc', 'loadP'],
  solar: ['pv1V', 'pv1I', 'pv1P', 'pv2V', 'pv2I', 'pv2P', 'pvToday', 'pvTotal'],
  battinfo: ['battP', 'battSoc', 'battV', 'battI', 'battTemp'],
  gridinfo: ['gridP', 'gridHz', 'ct1', 'ct2', 'ct3', 'ld1', 'ld2', 'ld3', 'gridV1', 'gridV2', 'gridV3', 'buyToday', 'buyTotal', 'sellToday', 'sellTotal'],
  loadinfo: ['loadP', 'loadToday', 'loadTotal', 'loadV1', 'loadV2', 'loadV3', 'loadP1', 'loadP2', 'loadP3'],
  detail: ['loadP', 'loadV1', 'loadV2', 'loadV3', 'loadP1', 'loadP2', 'loadP3', 'battP', 'battSoc', 'battV', 'battI', 'battTemp',
    'gridIntP', 'gridHz', 'gridV1', 'gridV2', 'gridV3', 'gridI1', 'gridI2', 'gridI3', 'ct1', 'ct2', 'ct3', 'ld1', 'ld2', 'ld3',
    'invP', 'invHz', 'invV1', 'invV2', 'invV3', 'invI1', 'invI2', 'invI3', 'invP1', 'invP2', 'invP3', 'acTemp',
    'pv1V', 'pv1I', 'pv1P', 'pv2V', 'pv2I', 'pv2P'],
};
export const factoryPoll = () => ({ screen: lcd.screen, keys: POLL[lcd.screen] || null });

function back() {
  if (['solar', 'battinfo', 'gridinfo', 'loadinfo', 'detail', 'setup'].includes(lcd.screen)) go('home');
  else if (lcd.screen !== 'home') go('setup');
}

export function renderFactory(root) {
  rerender = () => renderFactory(root);
  root.replaceChildren(buildFactory());
}

// The factory view's tree, without attaching it (periodic reads diff it into the page).
export function buildFactory() {
  const screen = SCREENS[lcd.screen] ? SCREENS[lcd.screen]() : settingsScreen(lcd.screen);
  const btn = (label, fn, cls) => h('button', { class: 'phys ' + (cls || ''), onclick: fn }, h('i'), h('span', null, label));
  const pages = PAGES[lcd.screen]?.pages.length ?? 1;
  return h('div', { class: 'lcdwrap' },
    h('div', { class: 'bezel' },
      h('div', { class: 'brand' }, 'Deye'),
      h('div', { class: 'lcd' }, screen),
      h('div', { class: 'physrow' },
        btn('Esc', back, 'esc'),
        btn('Up', () => PAGES[lcd.screen] && lcd.page > 0 && go(lcd.screen, lcd.page - 1), 'up'),
        btn('Down', () => PAGES[lcd.screen] && lcd.page < pages - 1 && go(lcd.screen, lcd.page + 1), 'down'),
        btn('Enter', () => lcd.screen === 'home' && go('setup'), 'enter'))),
    h('p', { class: 'muted lcdhint' }, state.lang === 'pl'
      ? 'Kliknij pole, żeby je zmienić. ✓ zapisuje zmiany z tego ekranu, ✗ je odrzuca. Żółte pola czekają na zapis.'
      : 'Click a field to change it. ✓ writes this screen\'s changes, ✗ drops them. Yellow fields are waiting to be written.'));
}
