// Redeems a GbbOptimizer pairing code (GbbDongle docs/protocol.md, "Pairing with
// GbbOptimizer"). The endpoint sends no CORS headers, so the page cannot
// read its answer; this side posts the code and returns the HTTP status and
// body, which the page validates exactly as in a browser
// (../src/connection.js, redeemCode). The code is never logged.

use std::time::Duration;

use serde::Serialize;

use crate::roots::GBBSOFT_ROOTS_PEM;

const PAIR_URL: &str = "https://gbboptimizer.gbbsoft.pl/Callback/GbbDongleJoin";
const MAX_BODY: usize = 8 * 1024;

#[derive(Serialize)]
pub struct PairAnswer {
    status: u16,
    body: String,
}

fn valid_code(code: &str) -> bool {
    (4..=40).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-')
}

pub fn client() -> Result<reqwest::Client, String> {
    let mut b = reqwest::Client::builder()
        .use_rustls_tls()
        .tls_built_in_root_certs(false)
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20));
    for c in reqwest::Certificate::from_pem_bundle(GBBSOFT_ROOTS_PEM).map_err(|e| e.to_string())? {
        b = b.add_root_certificate(c);
    }
    b.build().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pair_redeem(code: String) -> Result<PairAnswer, String> {
    if !valid_code(&code) {
        return Err("invalid code format".into());
    }
    let res = client()?
        .post(PAIR_URL)
        .json(&serde_json::json!({ "code": code }))
        .send()
        .await
        .map_err(|e| format!("network: {}", e.without_url()))?;
    let status = res.status().as_u16();
    let bytes = res.bytes().await.map_err(|e| format!("network: {}", e.without_url()))?;
    let body = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_BODY)]).into_owned();
    Ok(PairAnswer { status, body })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes() {
        assert!(valid_code("J-EEH7-ABCD"));
        assert!(!valid_code("j-eeh7-abcd"));
        assert!(!valid_code("J-EEH7-ABCD\"}"));
    }

    #[test]
    fn client_builds_with_pinned_roots() {
        client().unwrap();
    }
}
