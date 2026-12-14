// Trust anchors for *.gbbsoft.pl, shared by the MQTT and pairing clients.
// Only these roots are trusted, not the system store: the same pinning the
// dongle does (GbbDongle firmware/common/base.yaml).

pub const GBBSOFT_ROOTS_PEM: &[u8] = include_bytes!("../certs/gbbsoft-roots.pem");

/// Hosts the app may reach over TLS.
pub fn is_gbbsoft_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h.ends_with(".gbbsoft.pl")
        && h.len() > ".gbbsoft.pl".len()
        && h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

/// Plain-TCP MQTT is allowed only to a broker on this machine (bench tests
/// with a local mosquitto); the token never leaves the computer unencrypted.
pub fn is_loopback(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls_pki_types::{pem::PemObject, CertificateDer};
    use sha2::{Digest, Sha256};

    #[test]
    fn pinned_roots() {
        // SHA-256 of Certum Trusted Root CA and Certum Trusted Network CA, as
        // pinned in GbbDongle firmware/common/base.yaml (2026-12-14).
        let want = [
            "fe7696573855773e37a95e7ad4d9cc96c30157c15d31765ba9b15704e1ae78fd",
            "5c58468d55f58e497e743982d2b50010b6d165374acf83a7d4a32db768c4408e",
        ];
        let got: Vec<String> = CertificateDer::pem_slice_iter(GBBSOFT_ROOTS_PEM)
            .map(|c| Sha256::digest(c.unwrap().as_ref()).iter().map(|b| format!("{b:02x}")).collect())
            .collect();
        assert_eq!(got, want);
    }

    #[test]
    fn hosts() {
        assert!(is_gbbsoft_host("gbboptimizer10-mqtt.gbbsoft.pl"));
        assert!(is_gbbsoft_host("GBBOPTIMIZER-MQTT.gbbsoft.pl"));
        assert!(!is_gbbsoft_host("gbbsoft.pl"));
        assert!(!is_gbbsoft_host("evil.gbbsoft.pl.example.com"));
        assert!(!is_gbbsoft_host("x.gbbsoft.pl/"));
        assert!(is_loopback("127.0.0.1"));
        assert!(!is_loopback("192.168.1.166"));
    }
}
