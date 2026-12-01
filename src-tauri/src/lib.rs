mod ai;
mod commands;
mod db;
mod error;
mod library;
mod secrets;
mod settings;
mod state;
mod youtube;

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
            if let Err(e) = youtube::purge_expired_cache(&conn) {
                log::warn!("cache purge failed: {e}");
            }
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
            commands::ai::ai_chat_stream,
            commands::ai::ai_cancel,
            commands::ai::ai_profile,
            commands::ai::ai_memory_list,
            commands::ai::ai_memory_add,
            commands::ai::ai_memory_delete,
            commands::ai::ai_memory_clear,
            commands::sync::sync_query,
            commands::sync::sync_execute,
            commands::google::google_sign_in,
            commands::google::google_status,
            commands::google::google_access_token,
            commands::google::google_sign_out,
            commands::ai::ai_conversation_list,
            commands::ai::ai_conversation_get,
            commands::ai::ai_conversation_rename,
            commands::ai::ai_conversation_delete,
            commands::ai::ai_conversation_truncate,
            commands::youtube::yt_search,
            commands::youtube::yt_videos,
            commands::youtube::yt_chart,
            commands::youtube::yt_playlist,
            commands::youtube::yt_quota,
            commands::youtube::yt_resolve,
            commands::youtube::yt_channel_info,
            commands::youtube::channel_add,
            commands::youtube::channel_refresh,
            commands::youtube::channel_fetch_more,
            commands::library::watch_progress,
            commands::library::watch_ended,
            commands::library::watch_set_status,
            commands::library::watch_list,
            commands::library::watch_counts,
            commands::library::history_list,
            commands::library::history_clear,
            commands::library::history_remove_entry,
            commands::library::history_forget_video,
            commands::library::home_feed,
            commands::library::videos_get,
            commands::library::favorite_set,
            commands::library::favorites_list,
            commands::library::playlist_list,
            commands::library::playlist_items,
            commands::library::playlist_create,
            commands::library::playlist_add_videos,
            commands::library::watch_later_add,
            commands::library::playlist_remove_video,
            commands::library::playlist_delete,
            commands::library::playlist_import,
            commands::library::queue_get,
            commands::library::queue_add,
            commands::library::queue_remove,
            commands::library::queue_move,
            commands::library::queue_set_current,
            commands::library::queue_set_mode,
            commands::library::queue_clear,
            commands::library::channel_list,
            commands::library::channel_update,
            commands::library::channel_remove,
            commands::library::channel_videos,
            commands::library::category_list,
            commands::library::category_create,
            commands::library::category_rename,
            commands::library::category_delete,
            commands::library::station_list,
            commands::library::station_save,
            commands::library::station_touch,
            commands::library::station_delete,
            commands::library::radio_local_candidates,
        ])
        .run(tauri::generate_context!())
        .expect("Stream Player の起動に失敗しました");
}
