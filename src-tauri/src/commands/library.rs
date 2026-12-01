//! アプリ内データ（視聴状態・履歴・キュー・チャンネル・プレイリスト・ラジオ局）のコマンド

use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::library::{self, channels, playlists, queue, stations, watch, Video};
use crate::settings;
use crate::state::AppState;
use crate::youtube::Yt;

// ── 視聴状態・履歴 ───────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressResponse {
    pub status: String,
    pub progress: f64,
    pub history_id: Option<i64>,
}

/// 再生中に定期的に呼ぶ。10 秒以上再生したら履歴に記録する
#[tauri::command]
pub fn watch_progress(
    state: State<'_, AppState>,
    video_id: String,
    position: f64,
    duration: f64,
    history_id: Option<i64>,
    source: Option<String>,
) -> AppResult<ProgressResponse> {
    let conn = state.db()?;
    let threshold = settings::load(&conn)?.watched_threshold as f64 / 100.0;
    let r = watch::save_progress(&conn, &video_id, position, duration, threshold)?;
    let history_id = match history_id {
        Some(h) => {
            watch::update_listened(&conn, h, position)?;
            Some(h)
        }
        None if position >= watch::MIN_PROGRESS_SEC || duration <= 0.0 => {
            let src = source.as_deref().filter(|s| matches!(*s, "manual" | "radio" | "ai" | "queue")).unwrap_or("manual");
            Some(watch::record_play(&conn, &video_id, src)?)
        }
        None => None,
    };
    Ok(ProgressResponse { status: r.status, progress: r.progress, history_id })
}

#[tauri::command]
pub fn watch_ended(state: State<'_, AppState>, video_id: String) -> AppResult<()> {
    watch::mark_ended(&*state.db()?, &video_id)
}

#[tauri::command]
pub fn watch_set_status(state: State<'_, AppState>, ids: Vec<String>, status: String) -> AppResult<usize> {
    watch::set_status(&mut *state.db()?, &ids, &status)
}

#[tauri::command]
pub fn watch_list(state: State<'_, AppState>, filter: watch::WatchFilter) -> AppResult<Vec<Video>> {
    watch::list(&*state.db()?, &filter)
}

#[tauri::command]
pub fn watch_counts(state: State<'_, AppState>, filter: watch::WatchFilter) -> AppResult<watch::WatchCounts> {
    watch::counts(&*state.db()?, &filter)
}

#[tauri::command]
pub fn history_list(state: State<'_, AppState>, limit: Option<i64>, offset: Option<i64>) -> AppResult<Vec<watch::HistoryEntry>> {
    watch::history(&*state.db()?, limit.unwrap_or(100), offset.unwrap_or(0))
}

/// 利用者の操作のみ（AI のツールには無い）
#[tauri::command]
pub fn history_remove_entry(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    watch::remove_history_entry(&*state.db()?, id)
}

/// 利用者の操作のみ（AI のツールには無い）
#[tauri::command]
pub fn history_forget_video(state: State<'_, AppState>, video_id: String) -> AppResult<usize> {
    watch::forget_video(&mut *state.db()?, &video_id)
}

/// 利用者の操作のみ（AI のツールには無い）
#[tauri::command]
pub fn history_clear(state: State<'_, AppState>) -> AppResult<()> {
    watch::clear_history(&*state.db()?)
}

#[tauri::command]
pub fn home_feed(state: State<'_, AppState>) -> AppResult<watch::HomeFeed> {
    watch::home(&*state.db()?)
}

#[tauri::command]
pub fn videos_get(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<Vec<Video>> {
    library::videos_by_ids(&*state.db()?, &ids)
}

// ── お気に入り・プレイリスト ─────────────────────────────

#[tauri::command]
pub fn favorite_set(state: State<'_, AppState>, video_id: String, on: bool) -> AppResult<()> {
    playlists::set_favorite(&*state.db()?, &video_id, on)
}

#[tauri::command]
pub fn favorites_list(state: State<'_, AppState>) -> AppResult<Vec<Video>> {
    playlists::favorites(&*state.db()?)
}

#[tauri::command]
pub fn playlist_list(state: State<'_, AppState>) -> AppResult<Vec<playlists::Playlist>> {
    playlists::list(&*state.db()?)
}

#[tauri::command]
pub fn playlist_items(state: State<'_, AppState>, id: i64) -> AppResult<Vec<Video>> {
    playlists::items(&*state.db()?, id)
}

#[tauri::command]
pub fn playlist_create(state: State<'_, AppState>, name: String, video_ids: Vec<String>) -> AppResult<i64> {
    let mut conn = state.db()?;
    let id = playlists::create(&conn, &name, None, "")?;
    playlists::add_videos(&mut conn, id, &video_ids)?;
    Ok(id)
}

#[tauri::command]
pub fn playlist_add_videos(state: State<'_, AppState>, id: i64, video_ids: Vec<String>) -> AppResult<usize> {
    playlists::add_videos(&mut *state.db()?, id, &video_ids)
}

/// 「後で聴く」に追加
#[tauri::command]
pub fn watch_later_add(state: State<'_, AppState>, video_ids: Vec<String>) -> AppResult<usize> {
    let mut conn = state.db()?;
    let id = playlists::ensure_watch_later(&conn)?;
    playlists::add_videos(&mut conn, id, &video_ids)
}

#[tauri::command]
pub fn playlist_remove_video(state: State<'_, AppState>, id: i64, video_id: String) -> AppResult<()> {
    playlists::remove_video(&*state.db()?, id, &video_id)
}

#[tauri::command]
pub fn playlist_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    playlists::delete(&*state.db()?, id)
}

/// YouTube のプレイリストを保存する（最大 500 件）
#[tauri::command]
pub async fn playlist_import(state: State<'_, AppState>, youtube_id: String) -> AppResult<i64> {
    let yt = Yt::new(&state)?;
    let info = yt.playlist_info(&youtube_id).await?;
    let mut ids = Vec::new();
    let mut token: Option<String> = None;
    for _ in 0..10 {
        let (videos, next) = yt.playlist_page(&youtube_id, token.as_deref()).await?;
        ids.extend(videos.into_iter().map(|v| v.id));
        match next {
            Some(t) => token = Some(t),
            None => break,
        }
    }
    let mut conn = state.db()?;
    let id = playlists::create(&conn, &info.title, Some(&youtube_id), &info.description)?;
    playlists::add_videos(&mut conn, id, &ids)?;
    Ok(id)
}

// ── キュー ───────────────────────────────────────────────

#[tauri::command]
pub fn queue_get(state: State<'_, AppState>) -> AppResult<queue::QueueView> {
    queue::get(&*state.db()?)
}

/// 動画が DB に無ければ YouTube から詳細を取得してから追加する
#[tauri::command]
pub async fn queue_add(
    state: State<'_, AppState>,
    video_ids: Vec<String>,
    mode: Option<String>,
    added_by: Option<String>,
) -> AppResult<queue::QueueView> {
    let missing = {
        let conn = state.db()?;
        let have = library::videos_by_ids(&conn, &video_ids)?;
        video_ids.iter().filter(|id| !have.iter().any(|v| &v.id == *id)).cloned().collect::<Vec<_>>()
    };
    if !missing.is_empty() {
        Yt::new(&state)?.videos(&missing).await?;
    }
    let found: Vec<String> = library::videos_by_ids(&*state.db()?, &video_ids)?.into_iter().map(|v| v.id).collect();
    if found.is_empty() {
        return Err(AppError::Api("追加できる動画が見つかりませんでした".into()));
    }
    queue::add(&mut *state.db()?, &found, mode.as_deref().unwrap_or("end"), added_by.as_deref().unwrap_or("user"))
}

#[tauri::command]
pub fn queue_remove(state: State<'_, AppState>, item_id: i64) -> AppResult<queue::QueueView> {
    queue::remove(&mut *state.db()?, item_id)
}

#[tauri::command]
pub fn queue_move(state: State<'_, AppState>, item_id: i64, to_index: usize) -> AppResult<queue::QueueView> {
    queue::move_item(&mut *state.db()?, item_id, to_index)
}

#[tauri::command]
pub fn queue_set_current(state: State<'_, AppState>, item_id: Option<i64>) -> AppResult<queue::QueueState> {
    queue::set_current(&*state.db()?, item_id)
}

#[tauri::command]
pub fn queue_set_mode(state: State<'_, AppState>, shuffle: Option<bool>, repeat: Option<String>) -> AppResult<queue::QueueView> {
    queue::set_mode(&mut *state.db()?, shuffle, repeat)
}

#[tauri::command]
pub fn queue_clear(state: State<'_, AppState>, mode: String) -> AppResult<queue::QueueView> {
    queue::clear(&mut *state.db()?, &mode)
}

// ── チャンネル（DB） ─────────────────────────────────────

#[tauri::command]
pub fn channel_list(state: State<'_, AppState>) -> AppResult<Vec<channels::Channel>> {
    channels::list(&*state.db()?)
}

#[tauri::command]
pub fn channel_update(state: State<'_, AppState>, id: String, patch: channels::ChannelPatch) -> AppResult<()> {
    channels::update(&mut *state.db()?, &id, &patch)
}

/// 利用者の操作のみ
#[tauri::command]
pub fn channel_remove(state: State<'_, AppState>, id: String) -> AppResult<()> {
    channels::remove(&*state.db()?, &id)
}

#[tauri::command]
pub fn channel_videos(state: State<'_, AppState>, id: String, limit: Option<i64>, offset: Option<i64>) -> AppResult<Vec<Video>> {
    channels::videos_of(&*state.db()?, &id, limit.unwrap_or(60), offset.unwrap_or(0))
}

#[tauri::command]
pub fn category_list(state: State<'_, AppState>) -> AppResult<Vec<channels::Category>> {
    channels::categories(&*state.db()?)
}

#[tauri::command]
pub fn category_create(state: State<'_, AppState>, name: String, color: Option<String>) -> AppResult<i64> {
    channels::create_category(&*state.db()?, &name, color.as_deref())
}

#[tauri::command]
pub fn category_rename(state: State<'_, AppState>, id: i64, name: String) -> AppResult<()> {
    channels::rename_category(&*state.db()?, id, &name)
}

/// 利用者の操作のみ
#[tauri::command]
pub fn category_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    channels::delete_category(&*state.db()?, id)
}

// ── ラジオ局 ─────────────────────────────────────────────

#[tauri::command]
pub fn station_list(state: State<'_, AppState>) -> AppResult<Vec<stations::Station>> {
    stations::list(&*state.db()?)
}

#[tauri::command]
pub fn station_save(state: State<'_, AppState>, id: Option<i64>, name: String, config: stations::StationConfig) -> AppResult<i64> {
    stations::save(&*state.db()?, id, &name, &config)
}

#[tauri::command]
pub fn station_touch(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    stations::touch(&*state.db()?, id)
}

/// 利用者の操作のみ
#[tauri::command]
pub fn station_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    stations::delete(&*state.db()?, id)
}

/// 登録チャンネルから条件に合う動画を選ぶ（API を使わない）
#[tauri::command]
pub fn radio_local_candidates(
    state: State<'_, AppState>,
    config: stations::StationConfig,
    exclude_ids: Vec<String>,
    limit: Option<i64>,
) -> AppResult<Vec<Video>> {
    config.validate()?;
    stations::local_candidates(&*state.db()?, &config, &exclude_ids, limit.unwrap_or(20))
}
