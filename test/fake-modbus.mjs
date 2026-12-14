// Fake inverter for the local transports: the DemoLink register set served
// on loopback as
//   Modbus TCP            127.0.0.1:15020 (MBAP, transaction id echoed as sent)
//   Modbus RTU over TCP   127.0.0.1:15021
//   Solarman V5           127.0.0.1:15022 (logger serial 2712345678)
// and, with --pty <path>, as Modbus RTU on a serial line: the path is the
// device end handed out by `socat -d -d pty,raw,echo=0,link=A pty,raw,echo=0,link=B`.
// Usage: node test/fake-modbus.mjs [--model lv3|hv3|lv1] [--slave 1] [--pty /tmp/ttyFakeInv]

import net from 'node:net';
import fs from 'node:fs';
import { DemoLink } from '../src/demo-link.js';
import { fromHex, toHex } from '../src/modbus.js';

const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const model = arg('model', 'lv3');
const slave = Number(arg('slave', '1'));
const pty = arg('pty', null);
export const V5_SERIAL = 2712345678;
const dev = new DemoLink(model);

// RTU request in → RTU reply out (null: not for us, stay silent like a real slave).
function answer(rtu) {
  if (rtu[0] !== slave) return null;
  const reply = fromHex(dev.exec(toHex(rtu)));
  console.log(`${toHex(rtu)} -> ${toHex(reply)}`);
  return Buffer.from(reply);
}

// Length of the RTU request at the start of buf, or 0 if incomplete.
function rtuRequestLen(buf) {
  if (buf.length < 2) return 0;
  const fn = buf[1];
  if (fn === 0x10) return buf.length >= 7 ? 9 + buf[6] : 0;
  return 8; // FC03/04/06: slave, fn, 4 bytes, CRC
}

function rtuStream(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (let n = rtuRequestLen(buf); n && buf.length >= n; n = rtuRequestLen(buf)) {
      const frame = buf.subarray(0, n);
      buf = buf.subarray(n);
      onFrame(frame);
    }
  };
}

function crc16(bytes) {
  let c = 0xffff;
  for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1; }
  return c;
}
const withCrc = (body) => { const c = crc16(body); return Buffer.from([...body, c & 0xff, c >>> 8]); };

// Modbus TCP: MBAP header (txid, proto 0, length BE, unit) + PDU, no CRC.
net.createServer((s) => {
  let buf = Buffer.alloc(0);
  s.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 6) {
      const len = buf.readUInt16BE(4);
      if (buf.length < 6 + len) break;
      const head = buf.subarray(0, 4), adu = buf.subarray(6, 6 + len);
      buf = buf.subarray(6 + len);
      const reply = answer(withCrc([...adu]));
      if (!reply) continue;
      const pdu = reply.subarray(0, reply.length - 2);
      const out = Buffer.alloc(6 + pdu.length);
      head.copy(out, 0); out.writeUInt16BE(pdu.length, 4); pdu.copy(out, 6);
      s.write(out);
    }
  });
  s.on('error', () => {});
}).listen(15020, '127.0.0.1');

// RTU over TCP: raw RTU frames.
net.createServer((s) => {
  s.on('data', rtuStream((f) => { const r = answer(f); if (r) s.write(r); }));
  s.on('error', () => {});
}).listen(15021, '127.0.0.1');

// Solarman V5: request A5 | len LE | 10 45 | seq | 0 | serial LE | payload(15 + RTU) | sum | 15;
// reply A5 | len LE | 10 15 | seq | 0 | serial LE | 02 01 + 3x u32 | RTU | sum | 15.
net.createServer((s) => {
  let buf = Buffer.alloc(0);
  s.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 3) {
      const total = buf.readUInt16LE(1) + 13;
      if (buf.length < total) break;
      const f = buf.subarray(0, total);
      buf = buf.subarray(total);
      if (f[0] !== 0xa5 || f[3] !== 0x10 || f[4] !== 0x45 || f.readUInt32LE(7) !== V5_SERIAL) continue;
      const reply = answer(f.subarray(26, total - 2));
      const rtu = reply ?? Buffer.alloc(0); // a logger answers even when the inverter does not
      const out = Buffer.alloc(27 + rtu.length);
      out[0] = 0xa5; out.writeUInt16LE(14 + rtu.length, 1); out[3] = 0x10; out[4] = 0x15; out[5] = f[5];
      out.writeUInt32LE(V5_SERIAL, 7); out[11] = 0x02; out[12] = 0x01; rtu.copy(out, 25);
      let sum = 0; for (let i = 1; i < out.length - 2; i++) sum = (sum + out[i]) & 0xff;
      out[out.length - 2] = sum; out[out.length - 1] = 0x15;
      s.write(out);
    }
  });
  s.on('error', () => {});
}).listen(15022, '127.0.0.1');

if (pty) {
  const fd = fs.openSync(pty, 'r+');
  const rx = fs.createReadStream(null, { fd, autoClose: false });
  rx.on('data', rtuStream((f) => { const r = answer(f); if (r) fs.writeSync(fd, r); }));
}

console.log(`fake ${model} inverter, slave ${slave}: tcp 15020, rtu-over-tcp 15021, solarman v5 15022 (serial ${V5_SERIAL})${pty ? `, rtu ${pty}` : ''}`);
