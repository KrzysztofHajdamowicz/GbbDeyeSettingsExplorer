// End-to-end test of the local transports through tauri-driver: with
// test/fake-modbus.mjs running, connect over Modbus TCP, RTU over TCP,
// Solarman V5 and (with a pty path) Modbus RTU; check model detection, a full
// read and a write with read-back. Also checks that a non-LAN host is refused.
// Usage: tauri-driver & node test/e2e-local.mjs src-tauri/target/debug/deye-settings [/tmp/ttyApp]
const B = 'http://127.0.0.1:4444';
const call = async (m, p, body) => { const r = await fetch(B + p, { method: m, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (j.value && j.value.error) throw new Error(p + ': ' + j.value.message); return j.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [app, pty] = process.argv.slice(2);
const s = await call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app } } } });
const S = `/session/${s.sessionId}`;
const exec = (script, args = []) => call('POST', `${S}/execute/sync`, { script, args });
const click = (css) => exec('document.querySelector(arguments[0]).click()', [css]);
const waitFor = async (js, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await exec(js)) return true; await sleep(300); } return false; };
const logLines = () => exec('return [...document.querySelectorAll("#log li")].map(x=>x.textContent)');

// Settings go in through the app's own saved form state, then a reload: the
// serial port list only offers ports the OS enumerates, a pty is not one.
async function open(form) {
  await exec('localStorage.clear(); for (const [k, v] of Object.entries(arguments[0])) localStorage.setItem("deyeSettings." + k, JSON.stringify(v)); location.reload()',
    [{ lang: 'en', view: 'modern', model: 'auto', ...form }]);
  await sleep(500);
  await waitFor('return !!document.querySelector(".tabs")');
  await exec('[...document.querySelectorAll(".tabs .tab")].find(b => /Local|Lokal/.test(b.textContent)).click()');
  await waitFor('return !!document.querySelector("#localKind")');
}

const fail = [];
const cases = [
  ['tcp', { localKind: 'tcp', localHost: '127.0.0.1', localPort: 15020 }],
  ['rtutcp', { localKind: 'rtutcp', localHost: '127.0.0.1', localPort: 15021 }],
  ['solarmanv5', { localKind: 'solarmanv5', localHost: '127.0.0.1', localPort: 15022, localSerial: '2712345678' }],
  ...(pty ? [['rtu', { localKind: 'rtu', localDevice: pty, localBaud: 9600 }]] : []),
];
try {
  await waitFor('return !!document.querySelector("#plantId")');
  if (!(await exec('return !!window.__TAURI__?.core?.invoke'))) throw new Error('no Tauri bridge');

  await open({ localKind: 'tcp', localHost: '8.8.8.8', localPort: 502 });
  await click('#connect');
  if (!(await waitFor('return [...document.querySelectorAll("#log li")].some(x => /not a local-network address/.test(x.textContent))', 10000))) fail.push('public host not refused');

  for (const [name, form] of cases) {
    await open(form);
    await click('#connect');
    const ok = await waitFor('const b=document.querySelector("#readAll"); return b && !b.disabled && document.querySelectorAll("#modern input[data-id=maxCharge], input[data-id=maxCharge]").length > 0', 60000);
    if (!ok) { fail.push(`${name}: no full read`); console.log((await logLines()).slice(0, 8).join('\n')); continue; }
    const v = String(150 + Math.floor(Math.random() * 50));
    await exec('const i=document.querySelector("input[data-id=maxCharge]"); i.value=arguments[0]; i.dispatchEvent(new Event("change"))', [v]);
    await click('#saveAll'); await sleep(300); await click('#confirm-ok');
    await sleep(500);
    await waitFor('const b=document.querySelector("#readAll"); return b && !b.disabled', 20000);
    const log = await logLines();
    const tag = (re, what) => { if (!log.some((x) => re.test(x))) fail.push(`${name}: ${what}`); };
    tag(/Connected locally/, 'no connect line');
    tag(/register 0\) = 0x0500 → Deye 3F LV/, 'model not detected');
    tag(new RegExp(`register 108=${v}\\b`), `no read-back of 108=${v}`);
    console.log(`${name}: ${log.filter((x) => /Connected locally|register 0\)|register 108=/.test(x)).join(' | ')}`);
    await exec('[...document.querySelectorAll("button")].find(b => /^(Disconnect|Rozłącz)$/.test(b.textContent.trim()))?.click()');
    await sleep(500);
  }
  if (fail.length) { console.error('FAIL: ' + fail.join('; ')); process.exitCode = 1; } else console.log('PASS');
} finally { await call('DELETE', S); }
