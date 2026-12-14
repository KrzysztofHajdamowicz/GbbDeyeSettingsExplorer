# GbbDeyeSettingsExplorer

View and change the settings of a Deye hybrid inverter, remotely through the
GbbOptimizer cloud and a
[GbbDongle](https://github.com/KrzysztofHajdamowicz/gbbdongle) on the
inverter's RS485 port, or directly on the local network or an RS485 adapter.

Supported models, detected automatically from the inverter's identity
registers ([docs/autodiscovery.md](docs/autodiscovery.md)):

| Model | Register map | Factory view |
|---|---|---|
| Deye three-phase, low-voltage battery (SUN-xK-SG0xLP3) | Deye Modbus V105 | yes |
| Deye three-phase, high-voltage battery (SUN-xK-SG0xHP3) | as LV, HV scaling (0.1 V, 10 W) | yes |
| Deye single-phase, low-voltage battery (SUN-xK-SG0xLP1) | Deye single-phase reference | no |

The model can also be chosen by hand; the app then warns if the inverter
reports another one.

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

### Local connections (desktop app only)

| Transport | Typical device | Default port |
|---|---|---|
| Modbus TCP | Modbus TCP gateway (Waveshare, Elfin, USR) | 502 |
| Modbus RTU over TCP | Transparent serial server | 8899 |
| Solarman V5 | Deye/Solarman Wi-Fi logger stick (needs its serial number; **Find loggers** broadcasts on UDP 48899) | 8899 |
| Modbus RTU | USB-RS485 adapter on the inverter's BMS/485 port | 9600 8N1 |

The framing follows gbbconnect-go and GbbConnect2: Modbus TCP transaction ids
are sent little-endian, the Solarman V5 checksum of a reply is not checked
(the RTU CRC is), and the gaps between requests are the dongle's (100 ms after
a read, 3 s after a write). Network targets must be private, loopback or
link-local addresses: the app refuses to send Modbus to the internet.

Modbus RTU makes the app the bus master. Do not connect it to a bus that a
GbbDongle, a meter or another master already drives: two masters collide. On
Linux the user needs access to the serial device (usually the `dialout` group).

## Layout

| Path | What |
|---|---|
| `src/` | The page: Modbus framing, request queue, register maps (`settings-map.js`, `profiles.js`), model detection, views, log |
| `build.mjs` | Bundles `src/` into one file, `dist/deye-settings.html` |
| `src-tauri/` | Desktop shell: MQTT/TLS session (`mqtt.rs`), pairing POST (`pairing.rs`), local Modbus transports (`local.rs`), OS credential store (`secrets.rs`), pinned Certum roots |
| `test/` | Local broker, fake dongle, fake Modbus inverter, smoke test, model detection test, Tauri end-to-end tests |

## Build

```sh
npm install
npm run build                     # dist/deye-settings.html
npm run tauri build               # installer for this OS (needs Rust; on Linux the WebKitGTK and libudev dev packages)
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

For the local transports:

```sh
socat pty,raw,echo=0,link=/tmp/ttyApp pty,raw,echo=0,link=/tmp/ttyFakeInv &   # optional, for Modbus RTU
node test/fake-modbus.mjs --pty /tmp/ttyFakeInv   # --model lv3|hv3|lv1
```

then connect to 127.0.0.1 port 15020 (Modbus TCP), 15021 (RTU over TCP),
15022 (Solarman V5, logger 2712345678) or serial port `/tmp/ttyApp`.

## Status

Not yet tested against a real GbbOptimizer broker or inverter, nor any local
transport against real hardware (only against `test/fake-modbus.mjs`). The
high-voltage and single-phase maps are built from the specifications and
ha-solarman and are unverified on hardware. Register mappings marked
*unverified* in the app and the *GbbOptimizer* badges (settings the cloud may
overwrite) still need confirming.
