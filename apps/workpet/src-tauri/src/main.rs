// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;

const SESSION_CREDENTIAL_SERVICE: &str = "com.linlis.workpet.connector";

fn session_entry(account: &str) -> Result<keyring::Entry, String> {
    if account.trim().is_empty() || account.len() > 512 {
        return Err("invalid session credential account".to_string());
    }
    keyring::Entry::new(SESSION_CREDENTIAL_SERVICE, account)
        .map_err(|_| "Windows credential store is unavailable".to_string())
}

#[tauri::command]
fn save_session_credential(account: String, token: String) -> Result<(), String> {
    if token.is_empty() {
        return Err("session token is empty".to_string());
    }
    session_entry(&account)?
        .set_password(&token)
        .map_err(|_| "failed to save session credential".to_string())
}

#[tauri::command]
fn load_session_credential(account: String) -> Result<Option<String>, String> {
    match session_entry(&account)?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("failed to load session credential".to_string()),
    }
}

#[tauri::command]
fn delete_session_credential(account: String) -> Result<(), String> {
    match session_entry(&account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("failed to delete session credential".to_string()),
    }
}

/// 读取 ~/.workpet/config.json（WorkPet 桌面配置）
#[tauri::command]
fn get_config() -> Result<String, String> {
    let home = dirs::home_dir().ok_or_else(|| "cannot resolve home dir".to_string())?;
    let path: PathBuf = home.join(".workpet").join("config.json");
    std::fs::read_to_string(&path).map_err(|e| format!("read {}: {}", path.display(), e))
}

#[tauri::command]
fn exit_workpet(app: tauri::AppHandle) {
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_session_credential,
            load_session_credential,
            delete_session_credential,
            exit_workpet
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
