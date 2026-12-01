use tauri::State;

use crate::error::AppResult;
use crate::secrets::{self, SecretKind, SecretStatus};
use crate::settings::{self, AppSettings};
use crate::state::AppState;

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    settings::load(&*state.db()?)
}

/// 部分更新。例: `{ "volume": 50 }`
#[tauri::command]
pub fn update_settings(
    state: State<'_, AppState>,
    patch: serde_json::Value,
) -> AppResult<AppSettings> {
    settings::apply_patch(&*state.db()?, patch)
}

#[tauri::command]
pub fn reset_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    let defaults = AppSettings::default();
    settings::save(&*state.db()?, &defaults)?;
    Ok(defaults)
}

#[tauri::command]
pub fn get_api_key_status() -> Vec<SecretStatus> {
    vec![secrets::status(SecretKind::Claude), secrets::status(SecretKind::Youtube)]
}

#[tauri::command]
pub fn set_api_key(kind: SecretKind, value: String) -> AppResult<SecretStatus> {
    secrets::set(kind, &value)?;
    Ok(secrets::status(kind))
}

#[tauri::command]
pub fn delete_api_key(kind: SecretKind) -> AppResult<SecretStatus> {
    secrets::delete(kind)?;
    Ok(secrets::status(kind))
}
