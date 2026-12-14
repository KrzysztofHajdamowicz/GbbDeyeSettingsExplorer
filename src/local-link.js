// Direct Modbus link through the desktop app (src-tauri/src/local.rs): a
// USB-RS485 adapter, a Modbus TCP or RTU-over-TCP gateway, or a Solarman V5
// Wi-Fi logger. Same interface as GbbLink: send() takes RTU request frames
// (hex) and resolves with [{ request, response, error }]; the Rust side
// stops at the first failing line, like the dongle.

const invokeLocal = (cmd, args) => globalThis.__TAURI__.core.invoke(cmd, args);

export class LocalLink {
  // args: { kind: 'rtu', device, baud, parity, stopBits }
  //     | { kind: 'tcp' | 'rtutcp', host, port }
  //     | { kind: 'solarmanv5', host, port, serial }
  constructor(args) {
    this.args = args;
    this.session = null;
    this.queue = Promise.resolve();
    this.onlost = null;
  }

  async connect() {
    this.session = await invokeLocal('local_connect', { args: this.args });
  }

  close() {
    if (this.session !== null) invokeLocal('local_close', { session: this.session }).catch(() => {});
    this.session = null;
  }

  send(frames) {
    const run = async () => {
      if (this.session === null) throw new Error('disconnected');
      const res = await invokeLocal('local_send', { session: this.session, frames });
      return frames.map((request, i) => ({ request, response: res[i]?.response ?? null, error: res[i]?.error ?? null }));
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}

export const listPorts = () => invokeLocal('local_ports', {});
export const discoverLoggers = () => invokeLocal('local_discover', {});

// Human-readable target, for the header and the log.
export function describeLocal(a) {
  if (a.kind === 'rtu') return `Modbus RTU ${a.device} ${a.baud} 8${a.parity}${a.stopBits}`;
  const name = { tcp: 'Modbus TCP', rtutcp: 'RTU over TCP', solarmanv5: 'Solarman V5' }[a.kind];
  return `${name} ${a.host}:${a.port}${a.kind === 'solarmanv5' ? ` (logger ${a.serial})` : ''}`;
}
