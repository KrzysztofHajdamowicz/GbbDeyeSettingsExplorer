// In-page stand-in for the dongle and inverter, for trying the app without
// a broker. Same interface as GbbLink.

import { crc16, fromHex, toHex } from './modbus.js';

export class DemoLink {
  constructor() {
    const r = (this.regs = new Uint16Array(65536));
    const set = (a, v) => { r[a] = v & 0xffff; };
    set(0, 0x0500); set(1, 1); set(3, 0x4445); set(4, 0x4d4f); set(5, 0x3030); set(6, 0x3030); set(7, 0x3031);
    set(98, 1); set(99, 5600); set(100, 5600); set(101, 5500); set(102, 942); set(108, 230); set(109, 350); set(111, 1); set(112, 0);
    set(115, 6); set(116, 8); set(117, 5); set(118, 4600); set(119, 5200); set(120, 4800); set(121, 240); set(122, 0);
    set(123, 4800); set(124, (100 << 8) | 30); set(125, 40); set(126, 4900); set(127, (100 << 8) | 10); set(128, 350); set(129, 0); set(130, 1);
    set(133, 0); set(135, 95); set(137, 100); set(140, 0); set(141, 1); set(142, 1); set(143, 12000); set(145, 1); set(146, 0xff);
    [0, 500, 1000, 1500, 2000, 2200].forEach((t, i) => { set(148 + i, t); set(154 + i, 12000); set(160 + i, 4900); set(166 + i, [30, 30, 50, 50, 30, 30][i]); set(172 + i, i === 0 ? 1 : 0); });
    set(180, 60); set(183, 0); set(185, 2650); set(186, 1840); set(187, 5150); set(188, 4750); set(190, 8000); set(178, 10942); set(350, 2520); set(351, 1965); set(352, 5005); set(353, 4950); set(191, 8000); set(223, 0);
    const now = new Date();
    set(62, ((now.getFullYear() - 2000) << 8) | (now.getMonth() + 1)); set(63, (now.getDate() << 8) | now.getHours()); set(64, (now.getMinutes() << 8) | now.getSeconds());
    set(500, 2); set(514, 31); set(515, 52); set(520, 579); set(522, 46358); set(523, 1); set(524, 40088); set(526, 169); set(527, 60140);
    set(586, 1275); set(587, 5335); set(588, 87); set(590, 8); set(591, 16);
    set(598, 2360); set(599, 2370); set(600, 2300); set(604, 412); set(605, 425); set(606, 411); set(609, 5000);
    set(616, 2); set(617, 4); set(625, 1248); set(644, 2350); set(645, 2350); set(646, 2330);
    set(650, 373); set(651, 624); set(652, 172); set(653, 1169);
    set(607, 1248); set(610, 180); set(611, 185); set(612, 181); set(627, 2310); set(628, 2340); set(629, 2350);
    set(630, -50); set(631, -360); set(632, -520); set(633, -85); set(634, -726); set(635, -1050); set(636, -1861); set(638, 5000); set(541, 1375);
  }

  async connect() { await new Promise((r) => setTimeout(r, 300)); }
  close() {}

  exec(hex) {
    const f = fromHex(hex);
    const reply = (body) => { const c = crc16(body); return toHex([...body, c & 0xff, c >>> 8]); };
    const [slave, fn] = f;
    const start = (f[2] << 8) | f[3], count = (f[4] << 8) | f[5];
    if (fn === 3) {
      const body = [slave, 3, count * 2];
      for (let i = 0; i < count; i++) body.push(this.regs[start + i] >> 8, this.regs[start + i] & 0xff);
      return reply(body);
    }
    if (fn === 0x10) {
      for (let i = 0; i < count; i++) if (start + i < 60 || start + i >= 500) return reply([slave, 0x90, 2]);
      for (let i = 0; i < count; i++) this.regs[start + i] = (f[7 + i * 2] << 8) | f[8 + i * 2];
      return reply([slave, 0x10, f[2], f[3], f[4], f[5]]);
    }
    return reply([slave, fn | 0x80, 1]);
  }

  async send(frames) {
    const out = [];
    for (const request of frames) {
      const w = parseInt(request.substr(2, 2), 16) >= 5;
      await new Promise((r) => setTimeout(r, w ? 400 : 120));
      out.push({ request, response: this.exec(request), error: null });
    }
    return out;
  }
}
