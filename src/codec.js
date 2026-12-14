// Turns register words into setting values and back. A field may own a
// whole register, one byte of it, a bit, or a bit field; several fields can
// share a register (e.g. 124 = generator start SOC low byte / stop SOC high
// byte), so writes are computed against the register's last read value.

export function s16(w) { return w & 0x8000 ? w - 0x10000 : w; }

function decimals(scale) {
  const s = String(scale);
  return s.includes('.') ? s.split('.')[1].length : 0;
}

function word(f, raw, reg = f.reg) {
  const w = raw[reg];
  return w === undefined ? undefined : w;
}

export function fromRaw(f, raw) {
  if (f.decode) return f.decode(raw);
  const w = word(f, raw);
  if (w === undefined) return undefined;
  switch (f.kind) {
    case 'bool': return Boolean(((w >> f.bit) & 1) ^ (f.invert ? 1 : 0));
    // Deye two-bit switches: write 11 to enable, 10 to disable, 00/01 = no
    // action; the low bit of the pair reads as the state.
    case 'bool2': return Boolean((w >> f.shift) & 1);
    case 'enum': return (w >> (f.shift || 0)) & (f.mask ?? 0xffff);
    case 'time': {
      const h = Math.floor(w / 100), m = w % 100;
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
    // Low word at `reg`, high word at `hi` (default reg + 1).
    case 'u32': {
      const hi = raw[f.hi ?? f.reg + 1];
      if (hi === undefined) return undefined;
      return +(((hi << 16) >>> 0) + w) * (f.scale ?? 1);
    }
    default: {
      let v = f.byte === 'lo' ? w & 0xff : f.byte === 'hi' ? w >> 8 : w;
      if (f.signed) v = s16(v);
      if (f.offset) v -= f.offset;
      return +(v * (f.scale ?? 1)).toFixed(decimals(f.scale ?? 1));
    }
  }
}

// Returns an error message, or null when the value can be written.
export function validate(f, value) {
  if (f.kind === 'bool' || f.kind === 'bool2' || f.kind === 'enum' || f.decode) return null;
  if (f.kind === 'time') {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(value));
    if (!m) return 'HH:MM';
    const h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return 'HH:MM';
    if (mi % 5) return 'step 5 min';
    return null;
  }
  const v = Number(value);
  if (!Number.isFinite(v)) return 'not a number';
  if (f.min !== undefined && v < f.min) return `min ${f.min}`;
  if (f.max !== undefined && v > f.max) return `max ${f.max}`;
  const steps = v / (f.step ?? f.scale ?? 1);
  if (Math.abs(steps - Math.round(steps)) > 1e-6) return `step ${f.step ?? f.scale}`;
  return null;
}

// Applies a field value onto a copy of the register map; returns the
// registers it changes as {reg: word}.
export function toRaw(f, value, raw) {
  if (f.encode) return f.encode(value, raw);
  const w = raw[f.reg];
  if (w === undefined) throw new Error(`register ${f.reg} has not been read yet`);
  let n;
  switch (f.kind) {
    case 'bool': {
      const on = Boolean(value) !== Boolean(f.invert);
      n = on ? w | (1 << f.bit) : w & ~(1 << f.bit);
      break;
    }
    case 'bool2': {
      const pair = (value ? 0b11 : 0b10) << f.shift;
      n = (w & ~(0b11 << f.shift)) | pair;
      break;
    }
    case 'enum': {
      const mask = (f.mask ?? 0xffff) << (f.shift || 0);
      n = (w & ~mask) | ((Number(value) << (f.shift || 0)) & mask);
      break;
    }
    case 'time': {
      const [h, m] = String(value).split(':').map(Number);
      n = h * 100 + m;
      break;
    }
    default: {
      let v = Math.round(Number(value) / (f.scale ?? 1) + (f.offset || 0));
      if (f.byte === 'lo') n = (w & 0xff00) | (v & 0xff);
      else if (f.byte === 'hi') n = (w & 0x00ff) | ((v & 0xff) << 8);
      else n = v & 0xffff;
    }
  }
  return { [f.reg]: n & 0xffff };
}

export function format(f, value) {
  if (value === undefined) return '—';
  if (f.kind === 'bool' || f.kind === 'bool2') return value ? 'ON' : 'OFF';
  if (f.kind === 'enum' || f.kind === 'choice') return (f.options && f.options[value]) ?? String(value);
  if (f.kind === 'time') return value;
  const d = decimals(f.scale ?? 1);
  const s = typeof value === 'number' ? value.toFixed(d) : String(value);
  return f.unit ? `${s}${f.unit}` : s;
}

export function regsOf(f) {
  if (f.regs) return f.regs;
  if (f.kind === 'u32') return [f.reg, f.hi ?? f.reg + 1];
  return [f.reg];
}
