// App state, the read/write workflows and the page shell (connection form,
// toolbar, event log). The two views render the settings from here.

import { readFrame, writeFrame, parseResponse, planReads, planWrites } from './modbus.js';
import { fromRaw, toRaw, validate, format, regsOf } from './codec.js';
import { SETTINGS, LIVE, IDENTITY } from './settings-map.js';
import { PROFILES, applyProfile, detect, ID_START, ID_COUNT, ID_COUNT_SHORT } from './profiles.js';
import { GbbLink } from './gbb-link.js';
import { DemoLink } from './demo-link.js';
import { LocalLink, listPorts, discoverLoggers, describeLocal } from './local-link.js';
import { brokerFor, wsUrl, WS_URL_TEMPLATE, BROKER_URL_RE, NATIVE, normalizeCode, redeemCode, PLANT_ID_RE } from './connection.js';
import { STRINGS, LOG } from './i18n.js';
import { renderModern } from './views/modern.js';
import { renderFactory, buildFactory, factoryPoll } from './views/factory.js';

const LINES_PER_REQUEST = 8;
const store = (() => { try { return window.localStorage; } catch { return null; } })();
const saved = (k, d) => { try { return JSON.parse(store.getItem('deyeSettings.' + k)) ?? d; } catch { return d; } };
const keep = (k, v) => { try { store.setItem('deyeSettings.' + k, JSON.stringify(v)); } catch {} };

export const state = {
  lang: saved('lang', navigator.language?.startsWith('pl') ? 'pl' : 'en'),
  view: saved('view', 'modern'),
  conn: 'disconnected', // disconnected | connecting | connected | demo
  link: null,
  raw: {}, // register -> last word read from the inverter
  edits: {}, // setting id -> value typed but not written
  readAt: null,
  busy: false,
  log: [],
  logOpen: saved('logOpen', false),
  autoRefresh: saved('autoRefresh', true),
  model: null, // PROFILES key of the connected inverter
  device: null, // detect() result
  form: {
    tab: 'token', plantId: saved('plantId', ''), host: saved('host', ''), token: '', remember: false, stored: false,
    wsTemplate: saved(NATIVE ? 'brokerUrl' : 'wsTemplate', WS_URL_TEMPLATE), toTopic: saved('toTopic', ''), fromTopic: saved('fromTopic', ''), slave: saved('slave', 1), code: '', model: saved('model', 'auto'),
    // Direct links (desktop app): transport and its parameters.
    localKind: saved('localKind', 'tcp'), localDevice: saved('localDevice', ''), localBaud: saved('localBaud', 9600), localParity: saved('localParity', 'N'),
    localStop: saved('localStop', 1), localHost: saved('localHost', ''), localPort: saved('localPort', ''), localSerial: saved('localSerial', ''),
    ports: null, loggers: null,
  },
};

// Earlier builds could keep the token in localStorage; it lives only in the
// desktop app's OS credential store now.
try { localStorage.removeItem('deyeSettings.token'); } catch { /* storage blocked */ }

export const t = (k) => STRINGS[state.lang][k] ?? k;
const L = () => LOG[state.lang];
export const byId = {};
function reindex() {
  for (const k of Object.keys(byId)) delete byId[k];
  for (const s of SETTINGS) byId[s.id] = s;
}
reindex();

// ---- values -----------------------------------------------------------------

export function current(id) { return fromRaw(byId[id], state.raw); }
export function value(id) { return id in state.edits ? state.edits[id] : current(id); }
export function values() { return Object.fromEntries(SETTINGS.map((s) => [s.id, value(s.id)])); }
export function visible(s) { return !s.when || s.when(values()); }
export function isDirty(id) { return id in state.edits; }
export function errorOf(id) { return id in state.edits ? validate(byId[id], state.edits[id]) : null; }
export function live(key) { const f = LIVE[key]; return f ? format(f, fromRaw(f, state.raw)) : '—'; }
export function liveNum(key) { return LIVE[key] ? fromRaw(LIVE[key], state.raw) : undefined; }

export function setEdit(id, v) {
  const s = byId[id];
  const cur = current(id);
  const norm = s.kind === 'num' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : v;
  if (cur !== undefined && String(norm) === String(cur)) delete state.edits[id];
  else state.edits[id] = norm;
  render();
}

export function revert(ids) {
  for (const id of ids || Object.keys(state.edits)) delete state.edits[id];
  render();
}

export function serial() { return IDENTITY.serial.decode(state.raw); }

// ---- log --------------------------------------------------------------------

export function log(text, level = 'info') {
  state.log.push({ at: new Date(), text, level });
  if (state.log.length > 2000) state.log.splice(0, state.log.length - 2000);
  renderLog();
}

// ---- requests ---------------------------------------------------------------

async function sendFrames(frames) {
  const out = [];
  for (let i = 0; i < frames.length; i += LINES_PER_REQUEST) out.push(...(await state.link.send(frames.slice(i, i + LINES_PER_REQUEST))));
  return out;
}

function absorbReads(results, blocks, settingRegs, verbose, onError = (m) => log(m, 'err')) {
  let n = 0;
  results.forEach((r, i) => {
    const b = blocks[i];
    if (!r.response) return onError(L().lineError(`${b.start}–${b.start + b.count - 1}`, r.error || 'not executed'));
    const p = parseResponse(r.request, r.response);
    if (!p.ok) return onError(L().lineError(`${b.start}–${b.start + b.count - 1}`, p.error));
    p.values.forEach((v, k) => {
      const reg = b.start + k;
      state.raw[reg] = v;
      n++;
      if (verbose && settingRegs.has(reg)) log(L().read(reg, v), 'ok');
    });
  });
  return n;
}

async function withBusy(fn) {
  if (state.busy || !state.link) return;
  state.busy = true;
  render();
  let out;
  try { out = await fn(); } catch (e) { log(L().requestFail(e.message), 'err'); }
  state.busy = false;
  render();
  return out;
}

const settingRegs = () => new Set(SETTINGS.flatMap(regsOf));
const liveRegs = () => [...Object.values(LIVE).flatMap(regsOf), ...IDENTITY.serial.regs, IDENTITY.deviceType.reg];

// ---- model --------------------------------------------------------------------

// Reads the identity block and loads the matching register map. With a model
// chosen by hand that map is used, and a disagreeing detection is only logged.
async function discover() {
  const slave = Number(state.form.slave) || 1;
  const chosen = state.form.model;
  let raw = {};
  let err = null;
  for (const count of [ID_COUNT, ID_COUNT_SHORT]) {
    try {
      const [r] = await state.link.send([readFrame(slave, ID_START, count)]);
      const p = r.response ? parseResponse(r.request, r.response) : { ok: false, error: r.error || 'not executed' };
      if (p.ok) { p.values.forEach((v, i) => { raw[ID_START + i] = v; }); err = null; break; }
      err = p.error;
    } catch (e) { err = e.message; break; }
  }
  const d = err ? null : detect(raw);
  if (err) log(L().detectFail(err), 'err');
  else {
    Object.assign(state.raw, raw);
    log(L().detected(d, d.model ? PROFILES[d.model] : null, state.lang), d.model ? 'ok' : 'err');
    for (const n of d.notes) log(L().detectNote(n), 'warn');
  }
  const model = chosen !== 'auto' ? chosen : d?.model;
  if (!model) { log(t('pickModel'), 'err'); return false; }
  if (chosen !== 'auto' && d?.model && d.model !== chosen) log(L().modelMismatch(PROFILES[chosen].name, PROFILES[d.model].name), 'warn');
  state.device = d;
  state.model = model;
  applyProfile(model, d);
  reindex();
  if (!PROFILES[model].factory && state.view === 'factory') state.view = 'modern';
  return true;
}

export function readAll() {
  if (!state.model) return log(t('pickModel'), 'err');
  return withBusy(async () => {
    const sregs = settingRegs();
    const sBlocks = planReads([...sregs]);
    const lBlocks = planReads(liveRegs());
    for (const b of sBlocks) log(L().queuedRead(b.start, b.start + b.count - 1));
    const slave = Number(state.form.slave) || 1;
    const blocks = [...sBlocks, ...lBlocks];
    const res = await sendFrames(blocks.map((b) => readFrame(slave, b.start, b.count)));
    absorbReads(res.slice(0, sBlocks.length), sBlocks, sregs, true);
    const n = absorbReads(res.slice(sBlocks.length), lBlocks, sregs, false);
    log(L().liveRead(n), 'ok');
    // Edits that now equal the inverter's value are no longer changes.
    for (const id of Object.keys(state.edits)) if (String(state.edits[id]) === String(current(id))) delete state.edits[id];
    state.readAt = new Date();
  });
}

export function refreshLive() {
  return withBusy(async () => {
    const blocks = planReads(liveRegs());
    const res = await sendFrames(blocks.map((b) => readFrame(Number(state.form.slave) || 1, b.start, b.count)));
    log(L().liveRead(absorbReads(res, blocks, new Set(), false)), 'ok');
  });
}

// ---- 1 s refresh of the factory view's reading screens -------------------------
// One read at a time, the next one a second after the previous answer. Skipped
// while another request runs, a dialog is open, the window is hidden, or the
// cloud has a request out (GbbLink.cloudActive), and the log gets only the
// first of a run of identical errors.

const POLL_MS = 1000;
const CLOCK_EVERY = 30; // the home screen's clock (regs 62-64) every 30th read
let pollTimer = null;
let pollTicks = 0;
let pollErr = null;

function schedulePoll(ms = POLL_MS) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(pollOnce, ms);
}

async function pollOnce() {
  const link = state.link;
  if (!link) return; // connect() starts it again
  const { screen, keys } = state.view === 'factory' && PROFILES[state.model]?.factory ? factoryPoll() : {};
  if (!keys || !state.autoRefresh || state.busy || document.hidden || document.getElementById('confirm')?.open || link.cloudActive?.()) return schedulePoll();
  const regs = keys.flatMap((k) => regsOf(LIVE[k]));
  if (screen === 'home' && pollTicks++ % CLOCK_EVERY === 0) regs.push(62, 63, 64);
  // Wider gaps than readAll: fewer lines per request, a few unused words read.
  const blocks = planReads(regs, 60, 24);
  let next = POLL_MS;
  try {
    const res = await link.send(blocks.map((b) => readFrame(Number(state.form.slave) || 1, b.start, b.count)));
    if (state.link !== link) return;
    let err = null;
    absorbReads(res, blocks, new Set(), false, (m) => { err ??= m; });
    if (err) throw new Error(err);
    if (pollErr) log(L().pollOk, 'ok');
    pollErr = null;
    state.readAt = new Date();
  } catch (e) {
    if (state.link !== link) return;
    if (pollErr !== e.message) log(L().pollFail(e.message), 'err');
    pollErr = e.message;
    next = 5000;
  }
  refreshInPlace();
  schedulePoll(next);
}

// Diffs a fresh factory tree into the page instead of replacing it, so a click
// that straddles a refresh still lands. Listeners stay with the old nodes; the
// reading screens' handlers don't depend on the values shown.
function refreshInPlace() {
  const view = document.getElementById('view');
  if (state.view !== 'factory' || !view?.firstChild) return;
  morph(view.firstChild, buildFactory());
  const at = document.getElementById('readAt');
  if (at && state.readAt) at.textContent = `${t('lastRead')} ${state.readAt.toLocaleTimeString()}`;
}

function morph(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return a.replaceWith(b);
  if (a.nodeType === Node.TEXT_NODE) { if (a.data !== b.data) a.data = b.data; return; }
  if (a.nodeType !== Node.ELEMENT_NODE) return;
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  if (a.style.cssText !== b.style.cssText) a.style.cssText = b.style.cssText;
  if ('disabled' in a) a.disabled = b.disabled;
  const ac = [...a.childNodes], bc = [...b.childNodes];
  if (ac.length !== bc.length) return a.replaceChildren(...bc);
  ac.forEach((c, i) => morph(c, bc[i]));
}

// Register words the edits of `ids` produce, applied in order so that
// fields sharing a register (bytes, bits) combine.
export function plannedChanges(ids) {
  const work = { ...state.raw };
  const touched = new Set();
  for (const id of ids) {
    const s = byId[id];
    if (s.readonly || !visible(s)) continue;
    for (const r of regsOf(s)) if (state.raw[r] === undefined) throw new Error(t('notRead'));
    const err = validate(s, state.edits[id]);
    if (err) throw new Error(`${s.label}: ${err}`);
    for (const [r, w] of Object.entries(toRaw(s, state.edits[id], work))) { work[r] = w; touched.add(Number(r)); }
  }
  const changes = {};
  for (const r of touched) if (work[r] !== state.raw[r] || byId[ids.find((id) => regsOf(byId[id]).includes(r))]?.kind === 'bool2') changes[r] = work[r];
  return changes;
}

export function save(ids) {
  ids = (ids || Object.keys(state.edits)).filter((id) => id in state.edits && !byId[id].readonly && visible(byId[id]));
  if (!ids.length) return log(t('nothing'));
  let changes;
  try { changes = plannedChanges(ids); } catch (e) { return log(e.message, 'err'); }
  const rows = ids.map((id) => {
    const s = byId[id];
    return `${state.lang === 'pl' ? s.pl : s.label}: ${format(s, current(id))} → ${format(s, state.edits[id])}`;
  });
  const regRows = Object.entries(changes).map(([r, w]) => `${r}=${w}`);
  return confirmDialog(rows, regRows).then((ok) => ok && withBusy(async () => {
    const slave = Number(state.form.slave) || 1;
    const runs = planWrites(changes);
    for (const [r, w] of Object.entries(changes)) log(L().queuedWrite(r, w));
    const readBlocks = planReads(Object.keys(changes).map(Number));
    const frames = [...runs.map((r) => writeFrame(slave, r.start, r.values)), ...readBlocks.map((b) => readFrame(slave, b.start, b.count))];
    const res = await sendFrames(frames);
    res.slice(0, runs.length).forEach((r, i) => {
      const run = runs[i];
      const span = run.values.length > 1 ? `${run.start}–${run.start + run.values.length - 1}` : run.start;
      if (!r.response) return log(L().lineError(span, r.error || 'not executed'), 'err');
      const p = parseResponse(r.request, r.response);
      if (!p.ok) return log(L().lineError(span, p.error), 'err');
      run.values.forEach((v, k) => log(L().written(run.start + k, v), 'ok'));
    });
    absorbReads(res.slice(runs.length), readBlocks, new Set(Object.keys(changes).map(Number)), true);
    for (const id of ids) {
      const want = state.edits[id];
      const got = current(id);
      if (String(want) === String(got)) delete state.edits[id];
      else for (const r of regsOf(byId[id])) if (r in changes) log(L().mismatch(r, changes[r], state.raw[r]), 'warn');
    }
  }));
}

// ---- connection ---------------------------------------------------------------

function persistForm() {
  const f = state.form;
  keep('plantId', f.plantId); keep('host', f.host); keep(NATIVE ? 'brokerUrl' : 'wsTemplate', f.wsTemplate); keep('slave', f.slave);
  keep('toTopic', f.toTopic); keep('fromTopic', f.fromTopic);
}

export async function connect() {
  const f = state.form;
  if (f.tab === 'demo') {
    state.link = new DemoLink(f.model === 'auto' ? 'lv3' : f.model);
    await state.link.connect();
    state.conn = 'demo';
    log(L().demo, 'ok');
    render();
    if (!(await withBusy(discover))) return disconnect();
    await readAll();
    return schedulePoll();
  }
  if (f.tab === 'local') return connectLocal();
  if (f.tab === 'code') {
    const code = normalizeCode(f.code);
    f.code = '';
    const r = await redeemCode(code ?? '');
    if (r.status !== 'ok') { log(L().pairFail(r.status), 'err'); return render(); }
    Object.assign(f, { plantId: r.plantId, token: r.plantToken, host: r.host, tab: 'token' });
    log(L().paired(r.plantName, r.plantId, r.host), 'ok');
  }
  // Copied from GbbOptimizer's page, both often carry spaces around them.
  f.plantId = f.plantId.trim();
  f.token = f.token.trim();
  if (!PLANT_ID_RE.test(f.plantId) || !(f.token || (NATIVE && f.stored))) return log(`${t('plantId')} / ${t('plantToken')}?`, 'err');
  const host = f.host || brokerFor(f.plantId);
  const url = BROKER_URL_RE.test(f.host) ? f.host : wsUrl(f.wsTemplate, host);
  state.conn = 'connecting';
  persistForm();
  render();
  const link = new GbbLink({ url, plantId: f.plantId, plantToken: f.token || null, remember: NATIVE && f.remember, toTopic: f.toTopic || undefined, fromTopic: f.fromTopic || undefined });
  link.onlost = (why) => { state.conn = 'disconnected'; state.link = null; log(L().lost(why), 'err'); render(); };
  try {
    await link.connect();
  } catch (e) {
    state.conn = 'disconnected';
    log(L().connectFail(e.message), 'err');
    return render();
  }
  state.link = link;
  state.conn = 'connected';
  log(L().connected(f.plantId, url.replace(/^[a-z]+:\/\//, '').split('/')[0]), 'ok');
  if (link.storeError) log(L().storeFail(link.storeError), 'warn');
  else if (NATIVE && (f.remember || f.stored)) log(f.remember ? L().remembered(f.plantId) : L().forgotten(f.plantId), 'ok');
  f.stored = NATIVE && f.remember && !link.storeError;
  f.token = '';
  render();
  if (!(await withBusy(discover))) return disconnect();
  await readAll();
  return schedulePoll();
}

const LOCAL_PORTS = { tcp: 502, rtutcp: 8899, solarmanv5: 8899 };

function localArgs(f) {
  if (f.localKind === 'rtu') {
    if (!f.localDevice) throw new Error(t('localNoPort'));
    return { kind: 'rtu', device: f.localDevice, baud: Number(f.localBaud) || 9600, parity: f.localParity, stopBits: Number(f.localStop) === 2 ? 2 : 1 };
  }
  const host = f.localHost.trim();
  if (!host) throw new Error(t('localNoHost'));
  const port = Number(f.localPort) || LOCAL_PORTS[f.localKind];
  if (f.localKind !== 'solarmanv5') return { kind: f.localKind, host, port };
  const serial = Number(String(f.localSerial).trim());
  if (!Number.isInteger(serial) || serial <= 0 || serial > 0xffffffff) throw new Error(t('localNoSerial'));
  return { kind: 'solarmanv5', host, port, serial };
}

async function connectLocal() {
  const f = state.form;
  let args;
  try { args = localArgs(f); } catch (e) { return log(e.message, 'err'); }
  for (const k of ['localKind', 'localDevice', 'localBaud', 'localParity', 'localStop', 'localHost', 'localPort', 'localSerial', 'slave']) keep(k, f[k]);
  state.conn = 'connecting';
  render();
  const link = new LocalLink(args);
  try {
    await link.connect();
  } catch (e) {
    state.conn = 'disconnected';
    log(L().connectFail(String(e.message ?? e)), 'err');
    return render();
  }
  state.link = link;
  state.target = describeLocal(args);
  state.conn = 'connected';
  log(L().localConnected(state.target), 'ok');
  render();
  if (!(await withBusy(discover))) return disconnect();
  await readAll();
  return schedulePoll();
}

async function refreshPorts() {
  try { state.form.ports = await listPorts(); } catch (e) { state.form.ports = []; log(String(e.message ?? e), 'err'); }
  if (!state.form.localDevice && state.form.ports.length) state.form.localDevice = state.form.ports[0].name;
  render();
}

async function findLoggers() {
  state.form.loggers = 'searching';
  render();
  try { state.form.loggers = await discoverLoggers(); } catch (e) { state.form.loggers = []; log(String(e.message ?? e), 'err'); }
  log(L().loggersFound(state.form.loggers.length), state.form.loggers.length ? 'ok' : 'warn');
  render();
}

export function disconnect() {
  state.target = null;
  clearTimeout(pollTimer);
  state.model = null;
  state.device = null;
  pollErr = null;
  if (state.link) state.link.close();
  state.link = null;
  state.conn = 'disconnected';
  state.raw = {};
  state.edits = {};
  state.readAt = null;
  state.form.token = '';
  checkStored();
  render();
}

// ---- DOM ----------------------------------------------------------------------

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    // Through CSSOM, not a style attribute: the desktop app's CSP carries a
    // nonce, which makes WebKit drop 'unsafe-inline' and with it every
    // style attribute.
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

let confirmResolve = null;
function confirmDialog(rows, regs) {
  const dlg = document.getElementById('confirm');
  dlg.replaceChildren(
    h('h2', null, t('confirmTitle')),
    h('ul', null, rows.map((r) => h('li', null, r))),
    h('p', { class: 'muted' }, t('confirmBody'), ' ', h('code', null, regs.join(', '))),
    h('div', { class: 'row end' },
      h('button', { class: 'btn', onclick: () => close(false) }, t('cancel')),
      h('button', { class: 'btn primary', id: 'confirm-ok', onclick: () => close(true) }, t('write'))),
  );
  const close = (v) => { dlg.close(); confirmResolve?.(v); confirmResolve = null; };
  dlg.onclose = () => { confirmResolve?.(false); confirmResolve = null; };
  dlg.showModal();
  return new Promise((r) => { confirmResolve = r; });
}

function field(label, input) { return h('label', { class: 'field' }, h('span', null, label), input); }

// Desktop app: whether the OS credential store holds a token for the Plant
// Id in the form. The token itself never comes back to the page.
export async function checkStored() {
  const f = state.form;
  if (!NATIVE || !PLANT_ID_RE.test(f.plantId.trim())) { f.stored = false; return; }
  const id = f.plantId.trim();
  const stored = await globalThis.__TAURI__.core.invoke('token_stored', { plantId: id }).catch(() => false);
  if (f.plantId.trim() !== id) return;
  f.stored = stored;
  f.remember = f.remember || stored;
  if (state.conn === 'disconnected') render();
}

async function forgetToken() {
  const f = state.form;
  try {
    await globalThis.__TAURI__.core.invoke('token_forget', { plantId: f.plantId.trim() });
    f.stored = false; f.remember = false;
    log(L().forgotten(f.plantId.trim()), 'ok');
  } catch (e) { log(L().storeFail(String(e)), 'err'); }
  render();
}

function renderConnect() {
  const f = state.form;
  const tab = (id, label) => h('button', { class: 'tab' + (f.tab === id ? ' on' : ''), onclick: () => { f.tab = id; render(); } }, label);
  const inp = (key, attrs = {}) => h('input', { value: f[key], oninput: (e) => { f[key] = e.target.value; if (key === 'plantId') render(true); }, ...attrs });
  const derived = f.plantId ? brokerFor(f.plantId) : '';
  const body = {
    token: [
      field(t('plantId'), inp('plantId', { autocomplete: 'username', spellcheck: 'false', id: 'plantId', onchange: checkStored })),
      field(t('plantToken'), inp('token', { type: 'password', autocomplete: 'current-password', id: 'plantToken', placeholder: f.stored ? t('tokenStored') : '' })),
      field(t('broker'), inp('host', { placeholder: derived || 'gbboptimizerN-mqtt.gbbsoft.pl', spellcheck: 'false', id: 'host' })),
      // Only the desktop app can keep the token, in the OS credential store;
      // a browser page has no safe place for it.
      NATIVE ? h('div', { class: 'row' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'remember', checked: f.remember, onchange: (e) => { f.remember = e.target.checked; render(); } }), t('remember')),
        f.stored ? h('button', { class: 'btn small', type: 'button', id: 'forget', onclick: forgetToken }, t('forget')) : null) : null,
      NATIVE && f.stored && !f.remember ? h('p', { class: 'warn' }, t('forgetOnConnect')) : null,
    ],
    code: [
      field(t('code'), inp('code', { placeholder: 'J-EEH7-ABCD', spellcheck: 'false', autocomplete: 'off', id: 'pairCode' })),
      h('p', { class: 'warn' }, t('codeHint')),
    ],
    demo: [h('p', { class: 'muted' }, t('demoHint'))],
    local: NATIVE ? renderLocalForm(f, inp) : [],
  }[f.tab];
  return h('section', { class: 'card connect' },
    h('div', { class: 'tabs' }, tab('token', t('tabToken')), tab('code', t('tabCode')), NATIVE ? tab('local', t('tabLocal')) : null, tab('demo', t('tabDemo'))),
    h('form', { onsubmit: (e) => { e.preventDefault(); connect(); } },
      body,
      f.tab !== 'demo' && f.tab !== 'local' ? h('details', { class: 'adv' }, h('summary', null, t('advanced')),
        field(t(NATIVE ? 'brokerUrl' : 'wsUrl'), inp('wsTemplate', { spellcheck: 'false' })),
        field(t('toTopic'), inp('toTopic', { placeholder: '{PlantId}/ModbusInMqtt/toDevice', spellcheck: 'false' })),
        field(t('fromTopic'), inp('fromTopic', { placeholder: '{PlantId}/ModbusInMqtt/fromDevice', spellcheck: 'false' })),
        field(t('slave'), inp('slave', { type: 'number', min: 1, max: 247 }))) : null,
      field(t('model'), h('select', { id: 'model', onchange: (e) => { f.model = e.target.value; keep('model', f.model); } },
        h('option', { value: 'auto', selected: f.model === 'auto' ? '' : null }, t(f.tab === 'demo' ? 'modelDemoDefault' : 'modelAuto')),
        Object.values(PROFILES).map((p) => h('option', { value: p.id, selected: f.model === p.id ? '' : null }, `${p.name} · ${state.lang === 'pl' ? p.pl : p.en}`)))),
      h('div', { class: 'row end' }, h('button', { class: 'btn primary', type: 'submit', disabled: state.conn === 'connecting', id: 'connect' },
        f.tab === 'code' ? t('redeem') : t('connect')))));
}

function renderLocalForm(f, inp) {
  const sel = (key, options, attrs = {}) => h('select', { onchange: (e) => { f[key] = e.target.value; render(); }, ...attrs },
    options.map(([v, label]) => h('option', { value: v, selected: String(f[key]) === String(v) ? '' : null }, label)));
  const kinds = [['tcp', 'Modbus TCP'], ['rtutcp', 'Modbus RTU over TCP'], ['solarmanv5', 'Solarman V5 (logger Wi-Fi)'], ['rtu', 'Modbus RTU (USB-RS485)']];
  const out = [field(t('transport'), sel('localKind', kinds, { id: 'localKind' }))];
  if (f.localKind === 'rtu') {
    if (f.ports === null) refreshPorts();
    const ports = (f.ports || []).map((p) => [p.name, p.description ? `${p.name} · ${p.description}` : p.name]);
    if (f.localDevice && !ports.some(([n]) => n === f.localDevice)) ports.unshift([f.localDevice, f.localDevice]);
    out.push(
      h('div', { class: 'row' }, field(t('serialPort'), sel('localDevice', ports.length ? ports : [['', '—']], { id: 'localDevice' })),
        h('button', { class: 'btn small', type: 'button', onclick: refreshPorts }, '⟳')),
      h('div', { class: 'row' },
        field(t('baud'), sel('localBaud', [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => [b, String(b)]), { id: 'localBaud' })),
        field(t('parity'), sel('localParity', [['N', 'N'], ['E', 'E'], ['O', 'O']])),
        field(t('stopBits'), sel('localStop', [[1, '1'], [2, '2']]))),
      h('p', { class: 'warn' }, t('rtuHint')));
  } else {
    out.push(h('div', { class: 'row' },
      field(t('host'), inp('localHost', { id: 'localHost', placeholder: '192.168.1.50', spellcheck: 'false' })),
      field(t('port'), inp('localPort', { id: 'localPort', type: 'number', min: 1, max: 65535, placeholder: String(LOCAL_PORTS[f.localKind]) }))));
    if (f.localKind === 'solarmanv5') {
      const found = Array.isArray(f.loggers) ? f.loggers : [];
      out.push(
        h('div', { class: 'row' }, field(t('loggerSerial'), inp('localSerial', { id: 'localSerial', inputmode: 'numeric', placeholder: '27xxxxxxxx' })),
          h('button', { class: 'btn small', type: 'button', disabled: f.loggers === 'searching', onclick: findLoggers }, t('findLoggers'))),
        found.length ? h('div', { class: 'row' }, found.map((l) => h('button', { class: 'btn small', type: 'button',
          onclick: () => { f.localHost = l.ip; f.localSerial = String(l.serial); render(); } }, `${l.ip} · ${l.serial}`))) : null);
    }
    out.push(h('p', { class: 'muted' }, t('lanHint')));
  }
  out.push(field(t('slave'), inp('slave', { type: 'number', min: 1, max: 247 })));
  return out;
}

function renderToolbar() {
  const n = Object.keys(state.edits).length;
  const online = state.conn === 'connected' || state.conn === 'demo';
  const when = state.readAt ? `${t('lastRead')} ${state.readAt.toLocaleTimeString()}` : t('never');
  return h('div', { class: 'toolbar' },
    h('button', { class: 'btn big', id: 'readAll', disabled: !online || state.busy, onclick: readAll }, t('readAll')),
    h('button', { class: 'btn big primary', id: 'saveAll', disabled: !online || state.busy || !n, onclick: () => save() }, t('saveAll'), n ? h('span', { class: 'badge' }, n) : null),
    h('button', { class: 'btn', disabled: !n, onclick: () => revert() }, t('discard')),
    h('button', { class: 'btn', disabled: !online || state.busy, onclick: refreshLive }, t('refreshLive')),
    state.view === 'factory' ? h('label', { class: 'chk', title: t('autoRefreshHint') },
      h('input', { type: 'checkbox', id: 'autoRefresh', checked: state.autoRefresh, onchange: (e) => { state.autoRefresh = e.target.checked; keep('autoRefresh', state.autoRefresh); } }),
      ' ', t('autoRefresh')) : null,
    h('span', { class: 'muted grow', id: 'readAt' }, state.busy ? t('busy') : when),
    h('div', { class: 'seg' },
      h('button', { class: state.view === 'modern' ? 'on' : '', onclick: () => { state.view = 'modern'; keep('view', 'modern'); render(); } }, t('modern')),
      h('button', { class: state.view === 'factory' ? 'on' : '', disabled: !PROFILES[state.model]?.factory, title: PROFILES[state.model]?.factory ? null : t('factoryNA'),
        onclick: () => { state.view = 'factory'; keep('view', 'factory'); render(); } }, t('factory'))));
}

function renderHeader() {
  const s = state.conn;
  return h('header', null,
    h('h1', null, t('title')),
    h('span', { class: `pill ${s}`, id: 'connState' }, t('status_' + s), s === 'connected' ? ` · ${state.target ?? state.form.plantId}` : '',
      state.model ? ` · ${PROFILES[state.model].name}` : '', serial() ? ` · SN ${serial()}` : ''),
    h('span', { class: 'grow' }),
    s === 'connected' || s === 'demo' ? h('button', { class: 'btn small', onclick: disconnect }, t('disconnect')) : null,
    h('button', { class: 'btn small', onclick: () => { state.lang = state.lang === 'pl' ? 'en' : 'pl'; keep('lang', state.lang); render(); } }, state.lang === 'pl' ? 'EN' : 'PL'));
}

function renderLog() {
  const box = document.getElementById('log');
  if (!box) return;
  const list = h('ol', { class: 'loglist' }, state.log.slice(-500).map((e) =>
    h('li', { class: e.level }, h('time', null, e.at.toLocaleTimeString()), ' ', e.text)));
  box.replaceChildren(
    h('details', { open: state.logOpen, ontoggle: (e) => { state.logOpen = e.target.open; keep('logOpen', state.logOpen); } },
      h('summary', null, `${t('log')} (${state.log.length})`),
      h('div', { class: 'row end' },
        h('button', { class: 'btn small', onclick: () => navigator.clipboard?.writeText(state.log.map((e) => `${e.at.toISOString()} ${e.text}`).join('\n')) }, t('copy')),
        h('button', { class: 'btn small', onclick: () => { state.log = []; renderLog(); } }, t('clear'))),
      list));
  list.scrollTop = list.scrollHeight;
}

export function render(soft) {
  if (soft) return; // typing into the form: keep focus, nothing else depends on it
  const root = document.getElementById('app');
  const online = state.conn === 'connected' || state.conn === 'demo';
  const view = h('main', { id: 'view' });
  root.replaceChildren(renderHeader(), online ? renderToolbar() : renderConnect(), online ? view : null);
  if (online) (state.view === 'factory' && PROFILES[state.model]?.factory ? renderFactory : renderModern)(view);
  renderLog();
}

checkStored();
window.addEventListener('beforeunload', (e) => { if (Object.keys(state.edits).length || state.busy) e.preventDefault(); });
render();
