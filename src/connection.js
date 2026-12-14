// Where to connect: broker host from the Plant Id, the WebSocket URL, and
// pairing-code redemption (GbbDongle docs/protocol.md, "Pairing with GbbOptimizer").

// GbbOptimizer server 1 has Plant Ids without a prefix letter and the MQTT
// host gbboptimizer-mqtt.gbbsoft.pl; server N (2..25) uses prefix letter
// number N of the alphabet (B = 2) and gbboptimizerN-mqtt.gbbsoft.pl.
export function brokerFor(plantId) {
  const m = /^([A-Za-z])/.exec(plantId || '');
  if (!m) return 'gbboptimizer-mqtt.gbbsoft.pl';
  const n = m[1].toUpperCase().charCodeAt(0) - 64;
  return n >= 2 && n <= 26 ? `gbboptimizer${n}-mqtt.gbbsoft.pl` : null;
}

// Inside the desktop app (Tauri) the Rust side connects with MQTT over TLS
// on 8883, as the dongle does. In a plain browser only WebSocket is
// possible, which GbbOptimizer does not offer as of 2026-12-14; that path
// is the conventional one and stays editable in the UI.
export const NATIVE = Boolean(globalThis.__TAURI__);
export const WS_URL_TEMPLATE = NATIVE ? 'mqtts://{host}:8883' : 'wss://{host}/mqtt';
export const BROKER_URL_RE = NATIVE ? /^mqtts?:\/\// : /^wss?:\/\//;

export function wsUrl(template, host) {
  return template.replace('{host}', host);
}

export const PLANT_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

// Same normalization as the dongle (cloud_pairing.cpp): drop whitespace,
// upper-case, typographic dashes to '-', and regroup 8-10 letters/digits
// as [P-]XXXX-XXXX.
export function normalizeCode(input) {
  let s = String(input).replace(/[\s ]/g, '').toUpperCase().replace(/[‐-―−]/g, '-');
  const bare = s.replace(/-/g, '');
  if (!/^[A-Z0-9]+$/.test(bare) || bare.length < 4 || bare.length > 32) return null;
  if (bare.length >= 8 && bare.length <= 10) {
    const p = bare.slice(0, bare.length - 8);
    s = (p ? p + '-' : '') + bare.slice(-8, -4) + '-' + bare.slice(-4);
  }
  return s;
}

export const PAIR_URL = 'https://gbboptimizer.gbbsoft.pl/Callback/GbbDongleJoin';

// Redeems a pairing code. Browsers can only read the answer if the server
// sends CORS headers; GbbOptimizer did not as of 2026-12-14, which shows up
// here as a network error.
// The pairing endpoint sends no CORS headers, so a browser page cannot read
// its answer; the desktop app posts it from Rust (src-tauri/src/pairing.rs)
// and hands back the status and body.
async function nativeFetch(url, init) {
  const r = await globalThis.__TAURI__.core.invoke('pair_redeem', { code: JSON.parse(init.body).code });
  return { status: r.status, json: async () => JSON.parse(r.body) };
}

export async function redeemCode(code, fetchImpl = NATIVE ? nativeFetch : globalThis.fetch) {
  const norm = normalizeCode(code);
  if (!norm) return { status: 'invalid_format' };
  let res;
  try {
    res = await fetchImpl(PAIR_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: norm }), redirect: 'error' });
  } catch {
    return { status: 'network_error' };
  }
  if (res.status === 404) return { status: 'invalid_code' };
  if (res.status === 429) return { status: 'rate_limited' };
  if (res.status !== 200) return { status: 'server_error', http: res.status };
  let j;
  try { j = await res.json(); } catch { return { status: 'bad_response' }; }
  if (!j || !PLANT_ID_RE.test(String(j.plantId)) || typeof j.plantToken !== 'string' || !/^[\x20-\x7e]{1,128}$/.test(j.plantToken)
      || typeof j.mqttServer !== 'string' || !/^[a-z0-9.-]+\.gbbsoft\.pl$/i.test(j.mqttServer)) return { status: 'bad_response' };
  return { status: 'ok', plantId: String(j.plantId), plantToken: j.plantToken, plantName: String(j.plantName || '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 64), host: j.mqttServer };
}
