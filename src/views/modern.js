// Web-native view: live summary on top, settings grouped in cards, one
// row per setting with its own save/revert, Time of Use as a table.

import { state, t, h, byId, value, current, isDirty, errorOf, setEdit, revert, save, visible, live, liveNum } from '../app.js';
import { SETTINGS, GROUPS } from '../settings-map.js';
import { format } from '../codec.js';

const ORDER = ['battery', 'charge', 'work', 'tou', 'gen', 'basic', 'grid', 'advanced', 'wind'];
const VIEW_ONLY = new Set(['grid', 'advanced', 'wind']);
const label = (s) => (state.lang === 'pl' ? s.pl : s.label);

export function control(s, extra = {}) {
  const v = value(s.id);
  const unread = current(s.id) === undefined;
  const common = { disabled: unread || s.readonly || state.busy, 'data-id': s.id, 'aria-label': label(s), ...extra };
  if (s.readonly) return h('output', { class: 'ro' }, format(s, v));
  switch (s.kind) {
    case 'bool':
    case 'bool2':
      return h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: Boolean(v), onchange: (e) => setEdit(s.id, e.target.checked), ...common }), h('i'));
    case 'enum':
    case 'choice': {
      const opts = Object.entries(s.options);
      if (v !== undefined && !(String(v) in s.options)) opts.push([String(v), String(v)]);
      return h('select', { onchange: (e) => setEdit(s.id, s.kind === 'enum' ? Number(e.target.value) : e.target.value), ...common },
        v === undefined ? h('option', null, '—') : null,
        opts.map(([k, name]) => h('option', { value: k, selected: String(v) === k ? '' : null }, name)));
    }
    case 'time':
      return h('input', { type: 'time', step: 300, value: v ?? '', onchange: (e) => setEdit(s.id, e.target.value), ...common });
    default:
      return h('span', { class: 'num' },
        h('input', { type: 'number', inputmode: 'decimal', step: s.step ?? s.scale ?? 1, min: s.min, max: s.max, value: v ?? '',
          onchange: (e) => setEdit(s.id, e.target.value), ...common }),
        s.unit ? h('span', { class: 'unit' }, s.unit.trim()) : null);
  }
}

function chips(s) {
  const alert = s.alert && value(s.id) !== undefined && s.alert(value(s.id));
  return [
    alert ? h('span', { class: 'chip alert', title: t(alert) }, '⚠ ' + t(alert)) : null,
    s.managed ? h('span', { class: 'chip managed', title: t('managedHint') }, t('managed')) : null,
    s.unverified ? h('span', { class: 'chip unverified', title: `${t('unverifiedHint')}: ${s.unverified}` }, t('unverified')) : null,
  ];
}

function row(s) {
  const dirty = isDirty(s.id);
  const err = errorOf(s.id);
  const regs = s.regs || [s.reg];
  return h('div', { class: 'srow' + (dirty ? ' dirty' : '') + (err ? ' bad' : ''), id: 'row-' + s.id },
    h('div', { class: 'slabel' },
      h('b', null, label(s)), chips(s),
      h('small', null, state.lang === 'pl' ? `${s.label} · ` : '', `reg ${regs.join('+')}`,
        dirty ? ` · ${state.lang === 'pl' ? 'było' : 'was'} ${format(s, current(s.id))}` : '',
        err ? ` · ${err}` : '')),
    h('div', { class: 'sctl' }, control(s)),
    h('div', { class: 'sact' }, dirty ? [
      h('button', { class: 'btn small', title: t('revert'), onclick: () => revert([s.id]) }, '↺'),
      h('button', { class: 'btn small primary', disabled: Boolean(err) || state.busy, onclick: () => save([s.id]), 'data-save': s.id }, t('save')),
    ] : null));
}

function touTable() {
  const cols = ['grid', 'gen', 'sell', 'time', 'power', 'batt'].filter((c) => c !== 'sell' || SETTINGS.some((s) => s.col === 'sell'));
  const heads = { grid: t('gridCol'), gen: t('genCol'), sell: state.lang === 'pl' ? 'Sprzedaż' : 'Sell', time: t('fromLabel'), power: t('power'), batt: t('battery') };
  const cell = (n, c) => {
    const s = SETTINGS.find((x) => x.slot === n && x.col === c && visible(x));
    if (!s) return h('td');
    return h('td', { class: isDirty(s.id) ? 'dirty' : '' }, control(s));
  };
  const until = (n) => value(`tou${(n % 6) + 1}Time`) ?? '—';
  const dirtyIds = SETTINGS.filter((s) => s.group === 'tou' && isDirty(s.id)).map((s) => s.id);
  return h('div', null,
    h('div', { class: 'days' }, [byId.touEnable, ...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => byId['tou' + d])].map((s) =>
      h('label', { class: 'day' + (isDirty(s.id) ? ' dirty' : '') }, control(s), label(s)))),
    h('div', { class: 'scroll' }, h('table', { class: 'tou' },
      h('thead', null, h('tr', null, h('th', null, '#'), cols.map((c) => h('th', null, heads[c])), h('th', null, state.lang === 'pl' ? 'Do' : 'Until'))),
      h('tbody', null, [1, 2, 3, 4, 5, 6].map((n) => h('tr', null, h('td', null, n), cols.map((c) => cell(n, c)), h('td', { class: 'muted' }, until(n))))))),
    h('p', { class: 'row' }, chips({ managed: true }),
      dirtyIds.length ? [h('span', { class: 'grow' }),
        h('button', { class: 'btn small', onclick: () => revert(dirtyIds) }, '↺'),
        h('button', { class: 'btn small primary', disabled: state.busy, onclick: () => save(dirtyIds) }, `${t('save')} (${dirtyIds.length})`)] : null));
}

function liveTiles() {
  const battP = liveNum('battP');
  const gridP = liveNum('gridP');
  const tile = (title, big, ...lines) => h('div', { class: 'tile' }, h('span', null, title), h('b', null, big), lines.map((l) => h('small', null, l)));
  return h('section', { class: 'tiles' },
    tile(t('pv'), live('pv1P') === '—' ? '—' : `${(liveNum('pv1P') || 0) + (liveNum('pv2P') || 0)} W`, `PV1 ${live('pv1V')} · PV2 ${live('pv2V')}`, `${t('today')} ${live('pvToday')}`),
    tile(t('battery'), live('battSoc'), `${live('battV')} · ${live('battI')} · ${live('battTemp')}`,
      battP === undefined ? '' : `${battP > 0 ? (state.lang === 'pl' ? 'rozładowanie' : 'discharge') : (state.lang === 'pl' ? 'ładowanie' : 'charge')} ${Math.abs(battP)} W`),
    tile(t('grid'), live('gridP'), `${gridP > 0 ? 'BUY' : 'SELL'} · ${live('gridHz')}`, `L1 ${live('gridV1')} L2 ${live('gridV2')} L3 ${live('gridV3')}`),
    tile(t('load'), live('loadP'), `${live('loadP1')} / ${live('loadP2')} / ${live('loadP3')}`, `${t('today')} ${live('loadToday')}`));
}

export function renderModern(root) {
  const cards = ORDER.map((g) => {
    const rows = SETTINGS.filter((s) => s.group === g && visible(s));
    if (!SETTINGS.some((s) => s.group === g)) return null;
    const body = g === 'tou' ? touTable() : rows.map(row);
    if (VIEW_ONLY.has(g))
      return h('details', { class: 'card', id: 'group-' + g }, h('summary', null, h('h2', null, GROUPS[g][state.lang])), body);
    return h('section', { class: 'card', id: 'group-' + g }, h('h2', null, GROUPS[g][state.lang]), body);
  });
  root.replaceChildren(liveTiles(), h('div', { class: 'cards' }, cards));
}
