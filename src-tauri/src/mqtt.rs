// One MQTT session to the GbbOptimizer broker for the page's MqttTauri
// (../src/mqtt-tauri.js). The page sends toDevice requests and matches
// fromDevice answers itself; this side only carries bytes, with these
// limits:
// - TLS to *.gbbsoft.pl with the pinned Certum roots, or plain TCP to a
//   broker on this machine (bench);
// - subscribe and publish only under "{PlantId}/", no wildcards, so the
//   page cannot reach other plants' topics with this login;
// - the ClientID must end with "_{PlantId}" (GbbOptimizer rule) and must
//   not be the dongle's "GbbConnect2_{PlantId}", which the broker would
//   take over, dropping the dongle.
// The Plant Token is passed to the broker and the credential store only;
// it is never logged or put in an error message. Surrounding whitespace is
// dropped: copied from GbbOptimizer's page it often carries some.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use rumqttc::{AsyncClient, ConnectReturnCode, ConnectionError, Event, MqttOptions, Packet, QoS, TlsConfiguration, Transport};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{oneshot, Mutex};

use crate::roots::{is_gbbsoft_host, is_loopback, GBBSOFT_ROOTS_PEM};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const KEEPALIVE: Duration = Duration::from_secs(60);
// toDevice requests are capped at 16 KiB by the dongle (GbbDongle docs/protocol.md).
const MAX_PUBLISH: usize = 16 * 1024;
const MAX_INCOMING: usize = 64 * 1024;

#[derive(Default)]
pub struct MqttState {
    next_id: AtomicU64,
    session: Mutex<Option<Session>>,
}

struct Session {
    id: u64,
    prefix: String,
    client: AsyncClient,
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectArgs {
    host: String,
    port: u16,
    tls: bool,
    plant_id: String,
    /// None: use the token stored for this plant (secrets.rs).
    token: Option<String>,
    /// After a successful login, store the token (true) or remove any stored
    /// one (false).
    remember: bool,
    client_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    session: u64,
    /// Set when the credential store could not be updated; the session is
    /// up regardless.
    store_error: Option<String>,
}

#[derive(Clone, Serialize)]
struct MessageEvent {
    session: u64,
    topic: String,
    payload: String,
}

#[derive(Clone, Serialize)]
struct ClosedEvent {
    session: u64,
    reason: String,
}

fn valid_plant_id(p: &str) -> bool {
    (1..=32).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn check_connect(a: &ConnectArgs) -> Result<(), String> {
    if !valid_plant_id(&a.plant_id) {
        return Err("invalid Plant Id".into());
    }
    let suffix = format!("_{}", a.plant_id);
    if !a.client_id.ends_with(&suffix) || a.client_id.len() > 64 || a.client_id.starts_with("GbbConnect2_") {
        return Err("invalid MQTT client id".into());
    }
    match (a.tls, is_gbbsoft_host(&a.host), is_loopback(&a.host)) {
        (true, true, _) | (false, _, true) => Ok(()),
        (true, false, _) => Err("the app connects over TLS only to *.gbbsoft.pl brokers".into()),
        (false, _, false) => Err("plain MQTT is allowed only to a broker on this computer; use mqtts://".into()),
    }
}

fn describe(e: &ConnectionError) -> String {
    match e {
        ConnectionError::ConnectionRefused(ConnectReturnCode::BadUserNamePassword | ConnectReturnCode::NotAuthorized) => {
            "wrong Plant Id or Plant Token".into()
        }
        ConnectionError::ConnectionRefused(ConnectReturnCode::BadClientId) => "the broker rejected the client id".into(),
        ConnectionError::ConnectionRefused(code) => format!("the broker refused the connection ({code:?})"),
        ConnectionError::Tls(e) => format!("TLS: {e}"),
        ConnectionError::Io(e) => format!("network: {e}"),
        other => other.to_string(),
    }
}

fn qos(n: u8) -> Result<QoS, String> {
    match n {
        0 => Ok(QoS::AtMostOnce),
        1 => Ok(QoS::AtLeastOnce),
        2 => Ok(QoS::ExactlyOnce),
        _ => Err("invalid QoS".into()),
    }
}

fn check_topic(s: &Session, topic: &str) -> Result<(), String> {
    if topic.starts_with(&s.prefix) && topic.len() <= 256 && !topic.contains(['+', '#', '\0']) {
        Ok(())
    } else {
        Err(format!("topic outside {}", s.prefix))
    }
}

/// Opens the session (closing any previous one) and resolves once the broker
/// accepted the login. Returns the session id that later calls and the
/// mqtt-message / mqtt-closed events carry.
#[tauri::command]
pub async fn mqtt_connect(app: AppHandle, state: State<'_, MqttState>, mut args: ConnectArgs) -> Result<Connected, String> {
    args.plant_id = args.plant_id.trim().to_string();
    check_connect(&args)?;
    let token = match args.token.as_deref().map(str::trim) {
        Some(t) if !t.is_empty() => t.to_string(),
        _ => crate::secrets::load_async(args.plant_id.clone())
            .await?
            .ok_or("no Plant Token given and none stored for this plant")?,
    };
    if token.len() > 128 || token.chars().any(char::is_control) {
        return Err("invalid Plant Token".into());
    }
    let mut slot = state.session.lock().await;
    if let Some(old) = slot.take() {
        let _ = old.client.disconnect().await;
        old.task.abort();
    }
    let id = state.next_id.fetch_add(1, Ordering::Relaxed) + 1;

    let mut opts = MqttOptions::new(&args.client_id, &args.host, args.port);
    opts.set_credentials(&args.plant_id, &token);
    opts.set_keep_alive(KEEPALIVE);
    opts.set_clean_session(true);
    opts.set_max_packet_size(MAX_INCOMING, MAX_PUBLISH + 1024);
    if args.tls {
        opts.set_transport(Transport::tls_with_config(TlsConfiguration::Simple {
            ca: GBBSOFT_ROOTS_PEM.to_vec(),
            alpn: None,
            client_auth: None,
        }));
    }
    let (client, mut events) = AsyncClient::new(opts, 16);

    let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
    let task = tauri::async_runtime::spawn(async move {
        let mut ready = Some(ready_tx);
        loop {
            match events.poll().await {
                Ok(Event::Incoming(Packet::ConnAck(_))) => {
                    if let Some(tx) = ready.take() {
                        let _ = tx.send(Ok(()));
                    }
                }
                Ok(Event::Incoming(Packet::Publish(p))) => {
                    let _ = app.emit(
                        "mqtt-message",
                        MessageEvent { session: id, topic: p.topic, payload: String::from_utf8_lossy(&p.payload).into_owned() },
                    );
                }
                Ok(_) => {}
                Err(e) => {
                    // rumqttc would reconnect on the next poll; the page
                    // decides instead, so the session ends here.
                    let reason = describe(&e);
                    match ready.take() {
                        Some(tx) => {
                            let _ = tx.send(Err(reason));
                        }
                        None => {
                            let _ = app.emit("mqtt-closed", ClosedEvent { session: id, reason });
                        }
                    }
                    break;
                }
            }
        }
    });

    match tokio::time::timeout(CONNECT_TIMEOUT, ready_rx).await {
        Ok(Ok(Ok(()))) => {
            *slot = Some(Session { id, prefix: format!("{}/", args.plant_id), client, task });
            drop(slot);
            let stored = if args.remember {
                crate::secrets::save_async(args.plant_id, token).await
            } else {
                crate::secrets::forget_if_reachable_async(args.plant_id).await
            };
            Ok(Connected { session: id, store_error: stored.err() })
        }
        Ok(Ok(Err(reason))) => Err(reason),
        Ok(Err(_)) => Err("connection task ended".into()),
        Err(_) => {
            task.abort();
            Err(format!("no answer from the broker within {} s", CONNECT_TIMEOUT.as_secs()))
        }
    }
}

#[tauri::command]
pub async fn mqtt_subscribe(state: State<'_, MqttState>, session: u64, topic: String, qos: u8) -> Result<(), String> {
    let slot = state.session.lock().await;
    let s = slot.as_ref().filter(|s| s.id == session).ok_or("not connected")?;
    check_topic(s, &topic)?;
    s.client.subscribe(topic, self::qos(qos)?).await.map_err(|e| e.to_string())
}

/// Queues the message; QoS 1/2 delivery is then handled by the MQTT client.
/// The page's request timeout covers a message that never gets answered.
#[tauri::command]
pub async fn mqtt_publish(state: State<'_, MqttState>, session: u64, topic: String, payload: String, qos: u8) -> Result<(), String> {
    if payload.len() > MAX_PUBLISH {
        return Err(format!("request larger than {} bytes", MAX_PUBLISH));
    }
    let slot = state.session.lock().await;
    let s = slot.as_ref().filter(|s| s.id == session).ok_or("not connected")?;
    check_topic(s, &topic)?;
    s.client.publish(topic, self::qos(qos)?, false, payload).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mqtt_disconnect(state: State<'_, MqttState>, session: u64) -> Result<(), String> {
    let mut slot = state.session.lock().await;
    if slot.as_ref().is_some_and(|s| s.id == session) {
        let s = slot.take().unwrap();
        let _ = s.client.disconnect().await;
        // Give the DISCONNECT packet a moment to leave before the task stops.
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            s.task.abort();
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(host: &str, tls: bool, client: &str) -> ConnectArgs {
        ConnectArgs { host: host.into(), port: 8883, tls, plant_id: "J1234".into(), token: Some("t".into()), remember: false, client_id: client.into() }
    }

    #[test]
    fn connect_rules() {
        assert!(check_connect(&args("gbboptimizer10-mqtt.gbbsoft.pl", true, "DeyeSettingsab12cd34_J1234")).is_ok());
        assert!(check_connect(&args("127.0.0.1", false, "DeyeSettingsab12cd34_J1234")).is_ok());
        assert!(check_connect(&args("broker.example.com", true, "DeyeSettingsab12cd34_J1234")).is_err());
        assert!(check_connect(&args("gbboptimizer10-mqtt.gbbsoft.pl", false, "DeyeSettingsab12cd34_J1234")).is_err());
        assert!(check_connect(&args("gbboptimizer10-mqtt.gbbsoft.pl", true, "GbbConnect2_J1234")).is_err());
        assert!(check_connect(&args("gbboptimizer10-mqtt.gbbsoft.pl", true, "DeyeSettings_J9999")).is_err());
        let mut a = args("gbboptimizer10-mqtt.gbbsoft.pl", true, "DeyeSettings_J1234");
        a.plant_id = "J1234/#".into();
        assert!(check_connect(&a).is_err());
    }
}
