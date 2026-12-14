// Plant Token storage in the operating system's credential store: macOS
// Keychain, Windows Credential Manager, the Secret Service on Linux. One
// entry per Plant Id under the app's identifier. The page never receives a
// stored token back: mqtt_connect reads it here when the page passes none,
// and the page only learns whether one exists.

use keyring::Entry;

const SERVICE: &str = "info.hajdamowicz.deyesettings";

fn entry(plant_id: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, plant_id).map_err(describe)
}

fn describe(e: keyring::Error) -> String {
    match e {
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => {
            format!("the system credential store is not available ({e})")
        }
        other => other.to_string(),
    }
}

pub fn load(plant_id: &str) -> Result<Option<String>, String> {
    match entry(plant_id)?.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(describe(e)),
    }
}

pub fn save(plant_id: &str, token: &str) -> Result<(), String> {
    entry(plant_id)?.set_password(token).map_err(describe)
}

pub fn forget(plant_id: &str) -> Result<(), String> {
    match entry(plant_id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(describe(e)),
    }
}

/// forget() for a login without "remember": a store that cannot be reached
/// holds nothing to remove, so that is not an error there.
fn forget_if_reachable(plant_id: &str) -> Result<(), String> {
    match Entry::new(SERVICE, plant_id).and_then(|e| e.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry | keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_)) => Ok(()),
        Err(e) => Err(describe(e)),
    }
}

// The store calls can block (D-Bus round trips, a Keychain prompt), so they
// run off the async runtime's worker threads.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Whether a token is stored for this plant. An unavailable store counts as
/// "no", so the page simply asks for the token.
#[tauri::command]
pub async fn token_stored(plant_id: String) -> bool {
    blocking(move || load(&plant_id)).await.ok().flatten().is_some()
}

#[tauri::command]
pub async fn token_forget(plant_id: String) -> Result<(), String> {
    blocking(move || forget(&plant_id)).await
}

pub async fn load_async(plant_id: String) -> Result<Option<String>, String> {
    blocking(move || load(&plant_id)).await
}

pub async fn save_async(plant_id: String, token: String) -> Result<(), String> {
    blocking(move || save(&plant_id, &token)).await
}

pub async fn forget_if_reachable_async(plant_id: String) -> Result<(), String> {
    blocking(move || forget_if_reachable(&plant_id)).await
}
