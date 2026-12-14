// Local MQTT broker for development: plain TCP on 1883 (the fake dongle) and
// WebSocket on 9001 (the app). Accepts one plant: TEST1 / test-token.
// Usage: node test/dev-broker.mjs [--tcp 1883] [--ws 9001]
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Aedes } = require('aedes');
const { WebSocketServer, createWebSocketStream } = require('ws');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const aedes = await Aedes.createBroker();
aedes.authenticate = (client, user, pass, cb) => {
  const ok = user === 'TEST1' && pass && pass.toString() === 'test-token' && client.id.endsWith('_TEST1');
  if (!ok) { const e = new Error('auth'); e.returnCode = 4; return cb(e, false); }
  cb(null, true);
};
aedes.on('client', (c) => console.log('client', c.id));
aedes.on('clientDisconnect', (c) => console.log('gone', c.id));
net.createServer(aedes.handle).listen(arg('--tcp', 1883), () => console.log('tcp', arg('--tcp', 1883)));
const srv = http.createServer();
new WebSocketServer({ server: srv }).on('connection', (ws) => aedes.handle(createWebSocketStream(ws)));
srv.listen(arg('--ws', 9001), () => console.log('ws', arg('--ws', 9001)));
