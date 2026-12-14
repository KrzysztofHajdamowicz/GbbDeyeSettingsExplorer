// End-to-end test of the desktop app on Linux through tauri-driver
// (WebKitWebDriver): connect to test/dev-broker.mjs with test/fake-dongle.mjs
// running, read all, write register 108 and check the read-back.
// Usage: tauri-driver & node test/e2e-tauri.mjs src-tauri/target/debug/deye-settings
// Minimal W3C WebDriver client against tauri-driver (port 4444).
const B = 'http://127.0.0.1:4444';
const call = async (m, p, body) => { const r = await fetch(B + p, { method: m, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (j.value && j.value.error) throw new Error(p + ': ' + j.value.message); return j.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = process.argv[2];
const s = await call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app } } } });
const S = `/session/${s.sessionId}`;
const exec = (script, args = []) => call('POST', `${S}/execute/sync`, { script, args });
const find = async (css) => Object.values(await call('POST', `${S}/element`, { using: 'css selector', value: css }))[0];
const click = async (css) => call('POST', `${S}/element/${await find(css)}/click`, {});
const type = async (css, text) => { await exec(`const e=document.querySelector('${css}'); e.value=''; e.dispatchEvent(new Event('input'))`); return call('POST', `${S}/element/${await find(css)}/value`, { text }); };
const waitFor = async (js, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await exec(js)) return; await sleep(300); } throw new Error('timeout: ' + js); };
const shot = async (path) => { const b64 = await call('GET', `${S}/screenshot`); (await import('node:fs')).writeFileSync(path, Buffer.from(b64, 'base64')); };
try {
  await waitFor('return !!document.querySelector("#plantId")');
  console.log('tauri global:', await exec('return typeof window.__TAURI__ + " " + typeof window.__TAURI__?.core?.invoke'));
  await shot('e2e-connect.png');
  // 1) refused: TLS to a non-gbbsoft host
  await type('#plantId', 'TEST1'); await type('#plantToken', 'test-token'); await type('#host', 'mqtts://broker.example.com:8883');
  await click('#connect'); await sleep(1500);
  // 2) bad token on the local broker (plain MQTT on loopback)
  await exec('document.querySelector("#host").value=""; document.querySelector("#host").dispatchEvent(new Event("input"))');
  await type('#host', 'mqtt://127.0.0.1:1883');
  await exec('const t=document.querySelector("#plantToken"); t.value=""; t.dispatchEvent(new Event("input"))');
  await type('#plantToken', 'wrong'); await click('#connect'); await sleep(2500);
  await exec('const t=document.querySelector("#plantToken"); t.value=""; t.dispatchEvent(new Event("input"))');
  await type('#plantToken', 'test-token'); await click('#connect');
  await waitFor('const b=document.querySelector("#readAll"); return b && !b.disabled');
  // The view choice persists between runs; the edit below needs the modern one.
  await click('.seg button');
  await exec('const i=document.querySelector("input[data-id=maxCharge]"); i.value=String(150+Math.floor(Math.random()*50)); i.dispatchEvent(new Event("change"))');
  await click('#saveAll'); await sleep(300); await click('#confirm-ok');
  await sleep(500);
  await waitFor('const b=document.querySelector("#readAll"); return b && !b.disabled');
  await exec('document.querySelector("#log details").open=true');
  await shot('e2e-modern.png');
  const log = await exec('return [...document.querySelectorAll("#log li")].map(x=>x.textContent)');
  console.log(log.slice(0, 6).join('\n')); console.log('...'); console.log(log.slice(-5).join('\n'));
  const fail = [];
  if (!log.some((x) => /TLS only to \*\.gbbsoft\.pl/.test(x))) fail.push('non-gbbsoft TLS host not refused');
  if (!log.some((x) => /wrong Plant Id or Plant Token/.test(x))) fail.push('bad token not reported');
  if (!log.some((x) => /(Read|Pobrano) (register|rejestr) 108=/.test(x))) fail.push('no read-back of 108');
  if (log.some((x) => x.includes('test-token'))) fail.push('token appears in the log');
  if (fail.length) { console.error('FAIL: ' + fail.join('; ')); process.exitCode = 1; } else console.log('PASS');
} finally { await call('DELETE', S); }
