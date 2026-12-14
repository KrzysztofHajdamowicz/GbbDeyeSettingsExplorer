# GbbDeyeSettingsExplorer

View and change the settings of a Deye low-voltage three-phase inverter
remotely, through the GbbOptimizer cloud and a
[GbbDongle](https://github.com/KrzysztofHajdamowicz/gbbdongle) on the
inverter's RS485 port.

- **READ ALL** reads every mapped setting and the live readings.
- Change values, then **SAVE ALL** or save one setting. Every write is read
  back and compared.
- Event log: every queued, written and read register.
- Two views: a **factory view** that copies the inverter's LCD menu, and a
  **modern view** with settings grouped in cards.
- **Demo** mode simulates an inverter in the page; nothing leaves the computer.

## How it talks to the inverter

The app logs in to the plant's GbbOptimizer MQTT broker with the Plant Id and
Plant Token (or redeems a pairing code), publishes Modbus RTU frames to
`{PlantId}/ModbusInMqtt/toDevice` and reads the dongle's answers from
`{PlantId}/ModbusInMqtt/fromDevice`, the same protocol the cloud uses
(GbbDongle `docs/protocol.md`). Only function codes 0x03 and 0x10 are sent.

GbbOptimizer's brokers offer MQTT over TLS on port 8883 only, and the pairing
endpoint sends no CORS headers, so a plain browser page cannot reach either.
The desktop app (Tauri) does both from Rust and leaves everything else to the
same HTML page.

## Layout

| Path | What |
|---|---|
| `src/` | The page: Modbus framing, request queue, register map (`settings-map.js`), views, log |
| `build.mjs` | Bundles `src/` into one file, `dist/deye-settings.html` |
| `src-tauri/` | Desktop shell: MQTT/TLS session (`mqtt.rs`), pairing POST (`pairing.rs`), pinned Certum roots |
| `test/` | Local broker, fake dongle, smoke test, Tauri end-to-end test |

## Build

```sh
npm install
npm run build                     # dist/deye-settings.html
npm run tauri build               # installer for this OS (needs Rust; on Linux the WebKitGTK dev packages)
```

## Test locally without an inverter

```sh
npm run dev-broker &              # MQTT on 1883, WebSocket on 9001; plant TEST1 / test-token
npm run fake-dongle -- --chatter &
npm run smoke                     # protocol round trip
```

The desktop app can keep the Plant Token in the operating system's credential
store (macOS Keychain, Windows Credential Manager, Secret Service on Linux);
the page never stores it and never gets a stored token back.

In the app, use Plant Id `TEST1`, token `test-token` and broker
`mqtt://127.0.0.1:1883` (desktop) or `ws://127.0.0.1:9001` (browser). Plain
MQTT is accepted only to a broker on the same computer.

## Status

Not yet tested against a real GbbOptimizer broker or inverter. Register
mappings marked *unverified* in the app and the *GbbOptimizer* badges (settings
the cloud may overwrite) still need confirming.
