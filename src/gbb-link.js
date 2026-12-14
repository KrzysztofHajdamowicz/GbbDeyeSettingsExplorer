// Request/response over the GbbOptimizer ModbusInMqtt protocol
// (GbbDongle docs/protocol.md): a toDevice Header with Lines[] of RTU frames goes out,
// the dongle answers on fromDevice with the same Header, each line's Modbus
// replaced by the reply frame or an Error. Answers are matched by OrderId;
// fromDevice traffic for the cloud's own requests is ignored.
//
// The header never carries IsInvSetup: on the dongle that flag marks the
// cloud's hourly setup message and re-arms its emergency-set logic.
//
// One request at a time: the dongle holds a single pending request and a
// newer one replaces a queued one, so the app never has two in flight.

import { MqttWs } from './mqtt-ws.js';
import { MqttTauri } from './mqtt-tauri.js';
import { NATIVE } from './connection.js';

const utf8 = new TextDecoder();

function orderId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return 'DS' + btoa(String.fromCharCode(...b)).replace(/[+/=]/g, '');
}

export class GbbLink {
  // cfg: { url, plantId, plantToken, remember, toTopic, fromTopic, WebSocketImpl }
  // plantToken null (desktop app only): use the token in the OS credential store.
  constructor(cfg) {
    this.cfg = cfg;
    this.pending = null; // { id, resolve, reject, timer }
    this.queue = Promise.resolve();
    this.onlost = null;
  }

  topics() {
    const p = this.cfg.plantId;
    return {
      to: (this.cfg.toTopic || '{PlantId}/ModbusInMqtt/toDevice').replace('{PlantId}', p),
      from: (this.cfg.fromTopic || '{PlantId}/ModbusInMqtt/fromDevice').replace('{PlantId}', p),
    };
  }

  async connect() {
    const { url, plantId, plantToken, remember, WebSocketImpl } = this.cfg;
    // GbbOptimizer requires a ClientID ending with _{PlantId}. The prefix
    // must differ from the dongle's GbbConnect2_{PlantId}, or the broker
    // would drop the dongle's session in favour of this one.
    const rnd = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
    this.mqtt = new (NATIVE ? MqttTauri : MqttWs)({ url, clientId: `DeyeSettings${rnd}_${plantId}`, username: plantId, password: plantToken, remember, WebSocketImpl });
    this.mqtt.onmessage = (topic, payload) => this.onMessage(topic, payload);
    this.mqtt.onclose = (why) => {
      this.failPending(new Error(why));
      if (this.onlost) this.onlost(why);
    };
    await this.mqtt.connect();
    this.storeError = this.mqtt.storeError || null;
    await this.mqtt.subscribe(this.topics().from, 1);
  }

  close() {
    this.failPending(new Error('disconnected'));
    if (this.mqtt) this.mqtt.close();
  }

  failPending(err) {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.reject(err);
    this.pending = null;
  }

  onMessage(topic, payload) {
    if (topic !== this.topics().from || !this.pending) return;
    let msg;
    try { msg = JSON.parse(utf8.decode(payload)); } catch { return; }
    if (!msg || msg.OrderId !== this.pending.id) return;
    const p = this.pending;
    this.pending = null;
    clearTimeout(p.timer);
    p.resolve(msg);
  }

  // frames: array of RTU hex strings. Resolves with [{ request, response, error }]
  // in order. A line the dongle did not run (after a failed line) has neither.
  send(frames) {
    const run = async () => {
      const id = orderId();
      const now = Math.floor(Date.now() / 1000);
      const header = { OrderId: id, SendLastLog: 0, Lines: frames.map((m, i) => ({ LineNo: i, Timestamp: now, Modbus: m })) };
      const writes = frames.filter((f) => parseInt(f.substr(2, 2), 16) >= 5).length;
      // 1 s response timeout per line, 100 ms gap after reads, 3 s after
      // writes, plus room for a cloud request the dongle may be running.
      const timeoutMs = 20000 + frames.length * 1200 + writes * 3000;
      const answer = new Promise((resolve, reject) => {
        this.pending = {
          id,
          resolve,
          reject,
          timer: setTimeout(() => {
            this.pending = null;
            reject(new Error(`no answer from the dongle within ${Math.round(timeoutMs / 1000)} s`));
          }, timeoutMs),
        };
      });
      try {
        await this.mqtt.publish(this.topics().to, JSON.stringify(header), 1);
      } catch (e) {
        this.failPending(e);
      }
      const msg = await answer;
      const lines = Array.isArray(msg.Lines) ? msg.Lines : [];
      return frames.map((request, i) => {
        const l = lines.find((x) => x.LineNo === i) || {};
        return { request, response: l.Modbus && l.Modbus !== request ? l.Modbus : null, error: l.Error || null };
      });
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}
