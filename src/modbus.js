// Modbus RTU frames as uppercase hex strings, the format GbbDongle executes
// (GbbDongle docs/protocol.md, "Payload"). Deye LV three-phase inverters accept
// function 0x03 (read holding registers) and 0x10 (write multiple registers)
// only; there is no 0x06.

export function crc16(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 || /[^0-9a-f]/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function withCrc(body) {
  const crc = crc16(body);
  return toHex([...body, crc & 0xff, crc >>> 8]); // CRC low byte first
}

export function readFrame(slave, start, count) {
  if (count < 1 || count > 125) throw new RangeError('read count must be 1..125');
  return withCrc([slave, 0x03, start >>> 8, start & 0xff, count >>> 8, count & 0xff]);
}

export function writeFrame(slave, start, values) {
  const n = values.length;
  if (n < 1 || n > 123) throw new RangeError('write count must be 1..123');
  const body = [slave, 0x10, start >>> 8, start & 0xff, n >>> 8, n & 0xff, n * 2];
  for (const v of values) {
    const w = v & 0xffff;
    body.push(w >>> 8, w & 0xff);
  }
  return withCrc(body);
}

export const EXCEPTIONS = {
  1: 'illegal function',
  2: 'illegal data address',
  3: 'illegal data value',
  4: 'server device failure',
  6: 'server busy',
};

// Checks a response frame against the request it answers. Returns
// { ok: true, values } for a read, { ok: true } for a write, or
// { ok: false, error } with a readable reason.
export function parseResponse(requestHex, responseHex) {
  const req = fromHex(requestHex);
  const res = fromHex(responseHex);
  if (!req || !res) return { ok: false, error: 'invalid hex' };
  if (res.length < 5) return { ok: false, error: 'response too short' };
  const crc = crc16(res.subarray(0, res.length - 2));
  if (res[res.length - 2] !== (crc & 0xff) || res[res.length - 1] !== crc >>> 8)
    return { ok: false, error: 'invalid CRC in response' };
  if (res[0] !== req[0]) return { ok: false, error: `answer from slave ${res[0]}, asked ${req[0]}` };
  if (res[1] === (req[1] | 0x80)) {
    const code = res[2];
    return { ok: false, error: `Modbus exception ${code} (${EXCEPTIONS[code] || 'unknown'})`, exception: code };
  }
  if (res[1] !== req[1]) return { ok: false, error: `function ${res[1]} in answer, asked ${req[1]}` };
  if (req[1] === 0x03) {
    const count = (req[4] << 8) | req[5];
    if (res[2] !== count * 2 || res.length !== 5 + count * 2)
      return { ok: false, error: `expected ${count} registers, got ${res[2] / 2}` };
    const values = [];
    for (let i = 0; i < count; i++) values.push((res[3 + i * 2] << 8) | res[4 + i * 2]);
    return { ok: true, values };
  }
  if (req[1] === 0x10) {
    if (res.length !== 8) return { ok: false, error: 'malformed write acknowledgment' };
    for (let i = 2; i < 6; i++) if (res[i] !== req[i]) return { ok: false, error: 'write acknowledgment does not match' };
    return { ok: true };
  }
  return { ok: false, error: `unsupported function ${req[1]}` };
}

// Groups register addresses into read blocks of at most `maxCount`
// registers, bridging gaps up to `maxGap` (reading a few unused registers
// costs less than another frame and its 100 ms bus gap).
export function planReads(addresses, maxCount = 60, maxGap = 8) {
  const sorted = [...new Set(addresses)].sort((a, b) => a - b);
  const blocks = [];
  for (const a of sorted) {
    const last = blocks[blocks.length - 1];
    if (last && a - (last.start + last.count) <= maxGap && a - last.start < maxCount) last.count = a - last.start + 1;
    else blocks.push({ start: a, count: 1 });
  }
  return blocks;
}

// Groups changed registers {addr: value} into contiguous write runs.
export function planWrites(changes, maxCount = 32) {
  const addrs = Object.keys(changes).map(Number).sort((a, b) => a - b);
  const runs = [];
  for (const a of addrs) {
    const last = runs[runs.length - 1];
    if (last && a === last.start + last.values.length && last.values.length < maxCount) last.values.push(changes[a]);
    else runs.push({ start: a, values: [changes[a]] });
  }
  return runs;
}
