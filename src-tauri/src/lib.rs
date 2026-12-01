mod ai;
mod commands;
mod db;
mod error;
mod secrets;
mod settings;
mod state;

use tauri::Manager;

use state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("claude_radio.db");
            let conn = db::open(&db_path)?;
            log::info!("database ready: {}", db_path.display());
            app.manage(AppState::new(conn, data_dir, db_path));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app::get_app_info,
            commands::settings::get_settings,
            commands::settings::update_settings,
            commands::settings::reset_settings,
            commands::settings::get_api_key_status,
            commands::settings::set_api_key,
            commands::settings::delete_api_key,
            commands::ai::ai_chat,
            commands::ai::ai_test,
            commands::ai::ai_list_models,
            commands::ai::ollama_status,
            commands::ai::ollama_pull,
            commands::ai::ai_get_conversation,
            commands::ai::ai_new_conversation,
            commands::ai::ai_append_messages,
        ])
        .run(tauri::generate_context!())
        .expect("Claude Radio の起動に失敗しました");
}
