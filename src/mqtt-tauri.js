// MQTT through the desktop app's Rust side (src-tauri/src/mqtt.rs): the
// same interface as MqttWs, used when the page runs inside Tauri. The
// native side speaks MQTT over TLS on 8883 with the brokers' Certum roots
// pinned; the page never opens a socket itself.

const utf8out = new TextEncoder();

export class MqttTauri {
  // url: mqtts://host:port (TLS) or mqtt://127.0.0.1:port (bench broker only)
  // password null: the Rust side uses the token stored for this plant.
  // remember: store the token after login (true) or remove a stored one.
  constructor({ url, clientId, username, password, remember }) {
    this.cfg = { url, clientId, username, password, remember: Boolean(remember) };
    this.storeError = null;
    this.session = null;
    this.unlisten = [];
    this.onmessage = null; // (topic, Uint8Array payload)
    this.onclose = null; // (reason)
    this.connected = false;
  }

  async connect() {
    const T = globalThis.__TAURI__;
    const u = new URL(this.cfg.url);
    const tls = u.protocol === 'mqtts:';
    if (!tls && u.protocol !== 'mqtt:') throw new Error('broker URL must start with mqtts:// (or mqtt:// for a local bench broker)');
    const port = Number(u.port) || (tls ? 8883 : 1883);
    this.unlisten.push(
      await T.event.listen('mqtt-message', (e) => {
        if (e.payload.session === this.session) this.onmessage?.(e.payload.topic, utf8out.encode(e.payload.payload));
      }),
      await T.event.listen('mqtt-closed', (e) => {
        if (e.payload.session !== this.session || !this.connected) return;
        this.connected = false;
        this.dropListeners();
        this.onclose?.(e.payload.reason);
      }),
    );
    try {
      const r = await T.core.invoke('mqtt_connect', {
        args: { host: u.hostname, port, tls, plantId: this.cfg.username, token: this.cfg.password || null, remember: this.cfg.remember, clientId: this.cfg.clientId },
      });
      this.session = r.session;
      this.storeError = r.storeError ?? null;
    } catch (e) {
      this.dropListeners();
      throw new Error(String(e));
    }
    this.connected = true;
  }

  async subscribe(topic, qos = 1) {
    await globalThis.__TAURI__.core.invoke('mqtt_subscribe', { session: this.session, topic, qos });
  }

  async publish(topic, payload, qos = 1) {
    const text = typeof payload === 'string' ? payload : new TextDecoder().decode(payload);
    await globalThis.__TAURI__.core.invoke('mqtt_publish', { session: this.session, topic, payload: text, qos });
  }

  close() {
    if (this.session === null) return;
    this.connected = false;
    this.dropListeners();
    globalThis.__TAURI__.core.invoke('mqtt_disconnect', { session: this.session }).catch(() => {});
  }

  dropListeners() {
    for (const off of this.unlisten.splice(0)) off();
  }
}
