// End-to-end test of Plant Token storage in the OS credential store (Linux:
// Secret Service), through tauri-driver. Needs test/dev-broker.mjs and an
// unlocked keyring in the session bus, e.g.
//   dbus-run-session -- sh -c 'echo test | gnome-keyring-daemon --unlock --components=secrets; tauri-driver & node test/e2e-keychain.mjs <app>'
// Steps: connect with "remember" -> reconnect with an empty token field ->
// forget -> an empty token is refused.
const B = 'http://127.0.0.1:4444';
const call = async (m, p, body) => { const r = await fetch(B + p, { method: m, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (j.value && j.value.error) throw new Error(p + ': ' + j.value.message); return j.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s = await call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: process.argv[2] } } } });
const S = `/session/${s.sessionId}`;
const exec = (script, args = []) => call('POST', `${S}/execute/sync`, { script, args });
// Through the page, not element references: the connect form re-renders
// when the keychain lookup answers, which would leave a reference stale.
const click = (css) => exec('document.querySelector(arguments[0]).click()', [css]);
const type = (css, text) => exec('const e=document.querySelector(arguments[0]); e.value=arguments[1]; e.dispatchEvent(new Event("input"))', [css, text]);
const waitFor = async (js, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await exec(js)) return; await sleep(200); } throw new Error('timeout: ' + js); };
const logText = () => exec('return [...document.querySelectorAll("#log li")].map(x=>x.textContent)');
const online = 'const b=document.querySelector("#readAll"); return !!b';
const disconnect = async () => { await exec(`[...document.querySelectorAll('header button')].find(b=>/Disconnect|Rozłącz/.test(b.textContent)).click()`); await waitFor('return !!document.querySelector("#plantId")'); };
const fail = [];
try {
  await waitFor('return !!document.querySelector("#plantId")');
  await type('#host', 'mqtt://127.0.0.1:1883');
  await type('#plantId', 'TEST1');
  await exec('document.querySelector("#plantId").dispatchEvent(new Event("change"))');
  // Spaces around the token, as copied from GbbOptimizer's page.
  await type('#plantToken', '  test-token \t');
  if (!(await exec('return document.querySelector("#remember").checked'))) await click('#remember');
  await click('#connect');
  await waitFor(online);
  if (!(await logText()).some((x) => /stored in the system keychain|zapisany w pęku/.test(x))) fail.push('token not reported as stored');
  await disconnect();
  await waitFor('return !!document.querySelector("#forget")');
  if (await exec('return document.querySelector("#plantToken").value')) fail.push('token field not empty after disconnect');
  await click('#connect');
  await waitFor(online);
  await disconnect();
  await waitFor('return !!document.querySelector("#forget")');
  await click('#forget');
  await waitFor('return !document.querySelector("#forget")');
  await click('#connect'); await sleep(1000);
  if (await exec(online)) fail.push('connected without a token after forgetting it');
  if ((await logText()).some((x) => x.includes('test-token'))) fail.push('token appears in the log');
  if (fail.length) { console.error('FAIL: ' + fail.join('; ')); process.exitCode = 1; } else console.log('PASS');
} finally { await call('DELETE', S); }
