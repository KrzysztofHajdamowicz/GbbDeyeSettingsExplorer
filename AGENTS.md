# Notes for agents

- Owner: Krzysztof Hajdamowicz. Talk to him in Polish; code, comments, commits and docs are in English.
- Sibling repo: GbbDongle (firmware). Its `docs/protocol.md` plus Gbbsoft's GbbConnect2 are the protocol spec. Do not change protocol semantics here.
- Never write to a real inverter or redeem a real pairing code unless Krzysztof asks: a code generated with "new token" rotates the plant's token and the dongle loses the cloud.
- The Plant Token is stored only in the OS credential store, from Rust (`src-tauri/src/secrets.rs`); never in localStorage or a file, and a stored token is never handed back to the page.
- Never log the Plant Token or a pairing code, and never put them in an error message.
- The dongle holds one pending request; a newer one replaces a queued one. The app keeps one request in flight and matches answers by OrderId. The cloud's own requests share that slot. The factory view's reading screens re-read their registers every second; that loop waits while a cloud request seen on toDevice is unanswered (GbbLink.cloudActive), so keep any new periodic traffic behind the same check.
- Requests never carry `IsInvSetup`: the dongle treats it as the cloud's hourly setup message (GbbDongle `docs/protocol.md`, emergency sets).
- The MQTT ClientID must end with `_{PlantId}` and must not be `GbbConnect2_{PlantId}` (the dongle's), or the broker drops the dongle.
- Grid-code, advanced and wind settings are read-only on purpose. Factory reset and similar actions are never written.
- The Rust side trusts only the Certum roots in `src-tauri/certs/` (same as the dongle firmware) and connects over TLS only to `*.gbbsoft.pl`.
- Green CI proves that it builds. Say what you did not test against a real broker or inverter.
