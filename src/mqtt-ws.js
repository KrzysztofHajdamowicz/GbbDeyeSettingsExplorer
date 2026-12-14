// Minimal MQTT 3.1.1 client over WebSocket (subprotocol "mqtt"), enough for
// the GbbDongle request/response link: CONNECT with username/password,
// SUBSCRIBE, PUBLISH at QoS 0/1, receiving QoS 0/1/2, PINGREQ. Kept in-house
// so the app stays one auditable file with no third-party code.
//
// Credentials go only into the CONNECT packet; nothing here logs them.

const enc = new TextEncoder();
const dec = new TextDecoder();

function str(s) {
  const b = enc.encode(s);
  if (b.length > 0xffff) throw new RangeError('MQTT string too long');
  return [b.length >>> 8, b.length & 0xff, ...b];
}

function varint(n) {
  const out = [];
  do {
    let d = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) d |= 0x80;
    out.push(d);
  } while (n > 0);
  return out;
}

function packet(type, flags, body) {
  return new Uint8Array([(type << 4) | flags, ...varint(body.length), ...body]);
}

export const CONNACK_ERRORS = {
  1: 'broker does not accept MQTT 3.1.1',
  2: 'client ID rejected',
  3: 'broker unavailable',
  4: 'wrong Plant Id or Plant Token',
  5: 'not authorized',
};

export class MqttWs {
  constructor({ url, clientId, username, password, keepalive = 60, WebSocketImpl }) {
    this.opts = { url, clientId, username, password, keepalive };
    this.WS = WebSocketImpl || globalThis.WebSocket;
    this.nextId = 1;
    this.acks = new Map(); // packet id -> {resolve, reject}
    this.inflightQos2 = new Set();
    this.buf = new Uint8Array(0);
    this.onmessage = null; // (topic, Uint8Array payload)
    this.onclose = null; // (reason)
    this.connected = false;
  }

  connect(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { this.ws.close(); } catch {}
        reject(new Error(msg));
      };
      const timer = setTimeout(() => fail('no answer from the broker'), timeoutMs);
      try {
        this.ws = new this.WS(this.opts.url, ['mqtt']);
      } catch (e) {
        return fail(`cannot open ${this.opts.url}: ${e.message}`);
      }
      this.ws.binaryType = 'arraybuffer';
      this.ws.onopen = () => this.sendConnect();
      this.ws.onerror = () => fail('WebSocket connection failed (wrong address, port, or the broker has no WebSocket endpoint)');
      this.ws.onclose = (e) => {
        const was = this.connected;
        this.connected = false;
        clearInterval(this.pinger);
        for (const { reject: r } of this.acks.values()) r(new Error('connection closed'));
        this.acks.clear();
        if (!settled) fail(`connection closed by the broker (code ${e.code})`);
        else if (was && this.onclose) this.onclose(`connection closed (code ${e.code})`);
      };
      this.ws.onmessage = (ev) => this.feed(new Uint8Array(ev.data));
      this.onconnack = (rc) => {
        if (settled) return;
        if (rc !== 0) return fail(CONNACK_ERRORS[rc] || `broker refused the login (code ${rc})`);
        settled = true;
        clearTimeout(timer);
        this.connected = true;
        const ka = this.opts.keepalive;
        if (ka > 0) this.pinger = setInterval(() => this.raw(packet(12, 0, [])), (ka * 1000) / 2);
        resolve();
      };
    });
  }

  sendConnect() {
    const { clientId, username, password, keepalive } = this.opts;
    let flags = 0x02; // clean session
    const payload = [...str(clientId)];
    if (username != null) { flags |= 0x80; payload.push(...str(username)); }
    if (password != null) { flags |= 0x40; payload.push(...str(password)); }
    const body = [...str('MQTT'), 4, flags, keepalive >>> 8, keepalive & 0xff, ...payload];
    this.raw(packet(1, 0, body));
  }

  raw(bytes) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(bytes);
  }

  id() {
    const id = this.nextId;
    this.nextId = (this.nextId % 0xffff) + 1;
    return id;
  }

  waitAck(id, what, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.acks.delete(id); reject(new Error(`no ${what} from the broker`)); }, timeoutMs);
      this.acks.set(id, {
        resolve: (v) => { clearTimeout(t); this.acks.delete(id); resolve(v); },
        reject: (e) => { clearTimeout(t); this.acks.delete(id); reject(e); },
      });
    });
  }

  async subscribe(topic, qos = 1) {
    const id = this.id();
    const p = this.waitAck(id, 'SUBACK');
    this.raw(packet(8, 0x02, [id >>> 8, id & 0xff, ...str(topic), qos]));
    const rc = await p;
    if (rc === 0x80) throw new Error(`the broker refused the subscription to ${topic}`);
    return rc;
  }

  async publish(topic, payload, qos = 1) {
    const data = typeof payload === 'string' ? enc.encode(payload) : payload;
    const head = [...str(topic)];
    if (qos === 0) return this.raw(packet(3, 0, [...head, ...data]));
    const id = this.id();
    const p = this.waitAck(id, 'PUBACK');
    this.raw(packet(3, qos << 1, [...head, id >>> 8, id & 0xff, ...data]));
    return p;
  }

  close() {
    clearInterval(this.pinger);
    if (this.ws && this.ws.readyState === 1) this.raw(packet(14, 0, []));
    try { this.ws && this.ws.close(); } catch {}
  }

  feed(chunk) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    merged.set(chunk, this.buf.length);
    let pos = 0;
    for (;;) {
      if (merged.length - pos < 2) break;
      let len = 0, mult = 1, i = pos + 1, done = false;
      for (; i < merged.length && i < pos + 5; i++) {
        len += (merged[i] & 0x7f) * mult;
        mult *= 128;
        if (!(merged[i] & 0x80)) { done = true; i++; break; }
      }
      if (!done) break;
      if (merged.length - i < len) break;
      this.handle(merged[pos], merged.subarray(i, i + len));
      pos = i + len;
    }
    this.buf = merged.slice(pos);
  }

  handle(first, body) {
    const type = first >> 4;
    const u16 = (o) => (body[o] << 8) | body[o + 1];
    switch (type) {
      case 2: // CONNACK
        if (this.onconnack) this.onconnack(body[1]);
        break;
      case 3: { // PUBLISH
        const qos = (first >> 1) & 3;
        const tlen = u16(0);
        const topic = dec.decode(body.subarray(2, 2 + tlen));
        let off = 2 + tlen;
        let id = 0;
        if (qos > 0) { id = u16(off); off += 2; }
        const payload = body.slice(off);
        if (qos === 1) this.raw(packet(4, 0, [id >>> 8, id & 0xff]));
        if (qos === 2) {
          this.raw(packet(5, 0, [id >>> 8, id & 0xff]));
          if (this.inflightQos2.has(id)) break; // duplicate before PUBREL
          this.inflightQos2.add(id);
        }
        if (this.onmessage) this.onmessage(topic, payload);
        break;
      }
      case 4: { const a = this.acks.get(u16(0)); if (a) a.resolve(); break; } // PUBACK
      case 6: { // PUBREL
        const id = u16(0);
        this.inflightQos2.delete(id);
        this.raw(packet(7, 0, [id >>> 8, id & 0xff]));
        break;
      }
      case 9: { const a = this.acks.get(u16(0)); if (a) a.resolve(body[2]); break; } // SUBACK
      default: break; // PINGRESP and anything else
    }
  }
}
