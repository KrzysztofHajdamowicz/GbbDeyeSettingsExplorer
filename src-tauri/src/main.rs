// Desktop shell for the Deye settings page (../src, bundled to
// ../dist/deye-settings.html). The page holds all UI and protocol logic; this
// side only opens what a browser page cannot: MQTT over TLS to the
// GbbOptimizer broker (mqtt.rs), the pairing-code POST (pairing.rs) and the
// OS credential store for the Plant Token (secrets.rs), and direct Modbus
// links over serial, TCP and Solarman V5 (local.rs).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod local;
mod mqtt;
mod pairing;
mod roots;
mod secrets;

fn main() {
    // ring rather than aws-lc-rs (see Cargo.toml). rustls 0.23.48 deprecated
    // it for lacking post-quantum key exchange; the dongle's own TLS has
    // none either, so the cloud link gains nothing from it today.
    #[allow(deprecated)]
    rustls::crypto::ring::default_provider()
        .install_default()
        .expect("rustls crypto provider already installed");
    tauri::Builder::default()
        .manage(mqtt::MqttState::default())
        .manage(local::LocalState::default())
        .invoke_handler(tauri::generate_handler![
            mqtt::mqtt_connect,
            mqtt::mqtt_subscribe,
            mqtt::mqtt_publish,
            mqtt::mqtt_disconnect,
            pairing::pair_redeem,
            secrets::token_stored,
            secrets::token_forget,
            local::local_connect,
            local::local_send,
            local::local_close,
            local::local_ports,
            local::local_discover,
        ])
        .run(tauri::generate_context!())
        .expect("failed to start the application");
}
