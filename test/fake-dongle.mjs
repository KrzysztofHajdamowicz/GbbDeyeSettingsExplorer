// Plays a GbbDongle with a Deye LV three-phase inverter behind it: executes
// toDevice lines against an in-memory register bank and answers on
// fromDevice like the firmware (GbbDongle docs/protocol.md). For development only.
// Usage: node test/fake-dongle.mjs [--port 1883] [--chatter]
//   --chatter also publishes foreign responses, like the cloud's traffic.
import { createRequire } from 'node:module';
import { crc16, fromHex, toHex } from '../src/modbus.js';
const require = createRequire(import.meta.url);
const mqtt = require('mqtt');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const port = Number(arg('--port', 1883));
const regs = new Uint16Array(65536);
const set = (a, v) => { regs[a] = v & 0xffff; };
// Values from the owner's inverter menu photos (2026-12-14) where known.
set(0, 0x0500); set(1, 1); set(14, 0x2001); set(20, 120000 & 0xffff); set(21, 120000 >>> 16); set(22, 0x0203); set(3, 0x4148); set(4, 0x3132); set(5, 0x3334); set(6, 0x3536); set(7, 0x3738);
set(98, 1); set(99, 5600); set(100, 5600); set(101, 5500); set(102, 942); set(108, 230); set(109, 350); set(111, 1);
set(115, 6); set(116, 8); set(117, 5); set(118, 4600); set(119, 5200); set(120, 4800); set(121, 240); set(122, 0);
set(124, (100 << 8) | 30); set(125, 40); set(127, (100 << 8) | 10); set(128, 350); set(129, 0); set(130, 1);
set(140, 0); set(141, 1); set(142, 1); set(143, 12000); set(145, 1); set(146, 0xff);
[0, 500, 1000, 1500, 2000, 2200].forEach((t, i) => { set(148 + i, t); set(154 + i, 12000); set(160 + i, 4900); set(166 + i, [30, 30, 50, 50, 30, 30][i]); set(172 + i, i === 0 ? 1 : 0); });
set(223, 0); set(588, 87); set(587, 5335); set(586, 1275); set(590, 8); set(591, 16);
set(598, 2360); set(599, 2370); set(600, 2300); set(609, 5000); set(625, 1248); set(653, 1169);
set(644, 2350); set(645, 2350); set(646, 2330); set(650, 373); set(651, 624); set(652, 172);
set(520, 579); set(521, 0); set(522, 46358); set(523, 1); set(524, 40088); set(526, 169); set(527, 60140); set(529, 0);
set(500, 2);

const writable = (a) => a >= 60 && a < 500;
function exec(hex) {
  const f = fromHex(hex);
  if (!f || f.length < 4) return { error: 'Invalid Modbus hex string' };
  const crc = crc16(f.subarray(0, f.length - 2));
  if (f[f.length - 2] !== (crc & 0xff) || f[f.length - 1] !== crc >>> 8) return { error: 'Response timeout' };
  const reply = (body) => { const c = crc16(body); return { modbus: toHex([...body, c & 0xff, c >>> 8]) }; };
  const [slave, fn] = f;
  const start = (f[2] << 8) | f[3], count = (f[4] << 8) | f[5];
  if (fn === 0x03) {
    if (count < 1 || count > 125) return reply([slave, 0x83, 3]);
    const body = [slave, 3, count * 2];
    for (let i = 0; i < count; i++) body.push(regs[start + i] >>> 8, regs[start + i] & 0xff);
    return reply(body);
  }
  if (fn === 0x10) {
    for (let i = 0; i < count; i++) if (!writable(start + i)) return reply([slave, 0x90, 2]);
    for (let i = 0; i < count; i++) regs[start + i] = (f[7 + i * 2] << 8) | f[8 + i * 2];
    return reply([slave, 0x10, f[2], f[3], f[4], f[5]]);
  }
  return reply([slave, fn | 0x80, 1]);
}

const c = mqtt.connect(`mqtt://127.0.0.1:${port}`, { clientId: 'GbbConnect2_TEST1', username: 'TEST1', password: 'test-token' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let busy = Promise.resolve();
c.on('connect', () => { console.log('fake dongle connected'); c.subscribe('TEST1/ModbusInMqtt/toDevice', { qos: 1 }); });
c.on('message', (topic, buf) => {
  let h;
  try { h = JSON.parse(buf.toString()); } catch { return; }
  busy = busy.then(async () => {
    let failed = false;
    for (const l of h.Lines || []) {
      if (!l.Modbus) continue;
      if (failed) { delete l.Modbus; continue; }
      const isWrite = parseInt(l.Modbus.substr(2, 2), 16) >= 5;
      await sleep(isWrite ? 300 : 60);
      const r = exec(l.Modbus);
      if (r.error) { l.Error = r.error; delete l.Modbus; failed = true; } else l.Modbus = r.modbus;
      console.log(isWrite ? 'write' : 'read ', l.Modbus || l.Error);
    }
    Object.assign(h, { ProtocolVersion: 2, ClientVersion: 'fake', ClientName: 'GbbDongle', ClientEnvironment: 'GbbDongle/fake' });
    c.publish('TEST1/ModbusInMqtt/fromDevice', JSON.stringify(h), { qos: 2 });
  });
});
if (process.argv.includes('--chatter'))
  setInterval(() => c.publish('TEST1/ModbusInMqtt/fromDevice', JSON.stringify({ OrderId: 'cloud' + Date.now(), Lines: [] }), { qos: 2 }), 700);
