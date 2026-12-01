//! YouTube の検索・取得とチャンネル登録のコマンド

use futures_util::future::join_all;
use serde::Serialize;
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::library::{self, channels, channels::ChannelInfo, Video};
use crate::settings;
use crate::state::AppState;
use crate::youtube::{self, parse, PlaylistInfo, SearchOptions, SearchResults, Yt};

#[tauri::command]
pub async fn yt_search(state: State<'_, AppState>, query: String, options: Option<SearchOptions>) -> AppResult<SearchResults> {
    Yt::new(&state)?.search(&query, &options.unwrap_or_default()).await
}

#[tauri::command]
pub async fn yt_videos(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<Vec<Video>> {
    if ids.len() > 200 {
        return Err(AppError::Validation("一度に取得できるのは 200 件までです".into()));
    }
    Yt::new(&state)?.ensure_videos(&ids).await
}

#[tauri::command]
pub async fn yt_chart(state: State<'_, AppState>, category_id: Option<String>, max: Option<u32>) -> AppResult<Vec<Video>> {
    Yt::new(&state)?.chart(category_id.as_deref(), max.unwrap_or(24)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistPage {
    pub info: Option<PlaylistInfo>,
    pub videos: Vec<Video>,
    pub next_page_token: Option<String>,
}

#[tauri::command]
pub async fn yt_playlist(state: State<'_, AppState>, id: String, page_token: Option<String>) -> AppResult<PlaylistPage> {
    let yt = Yt::new(&state)?;
    let info = if page_token.is_none() { Some(yt.playlist_info(&id).await?) } else { None };
    let (videos, next_page_token) = yt.playlist_page(&id, page_token.as_deref()).await?;
    Ok(PlaylistPage { info, videos, next_page_token })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaInfo {
    pub used_today: i64,
    pub daily_limit: i64,
}

#[tauri::command]
pub fn yt_quota(state: State<'_, AppState>) -> AppResult<QuotaInfo> {
    Ok(QuotaInfo { used_today: youtube::quota_used_today(&*state.db()?)?, daily_limit: youtube::DAILY_QUOTA })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ResolveResult {
    Video { video: Video, playlist_id: Option<String> },
    Playlist { info: PlaylistInfo },
    Channel { channel: ChannelInfo, registered: bool },
    Search { query: String },
}

/// URL・動画 ID・チャンネル ID・@ハンドルを判別して取得する
#[tauri::command]
pub async fn yt_resolve(state: State<'_, AppState>, input: String) -> AppResult<ResolveResult> {
    let parsed = parse::parse_input(&input);
    if let parse::Parsed::Search(q) = parsed {
        return Ok(ResolveResult::Search { query: q });
    }
    let yt = Yt::new(&state)?;
    let channel = match parsed {
        parse::Parsed::Video { id, playlist } => {
            let video = yt.videos(&[id]).await?.pop().ok_or_else(|| AppError::Api("動画が見つかりません（削除・非公開の可能性があります）".into()))?;
            return Ok(ResolveResult::Video { video, playlist_id: playlist });
        }
        parse::Parsed::Playlist(id) => return Ok(ResolveResult::Playlist { info: yt.playlist_info(&id).await? }),
        parse::Parsed::Channel(id) => yt.channels(&[id]).await?.pop().ok_or_else(|| AppError::Api("チャンネルが見つかりません".into()))?,
        parse::Parsed::Handle(h) => yt.channel_by_handle(&h).await?,
        parse::Parsed::CustomName(name) => {
            let r = yt.search(&name, &SearchOptions { kind: Some("channel".into()), max_results: Some(1), ..Default::default() }).await?;
            r.channels.into_iter().next().ok_or_else(|| AppError::Api(format!("「{name}」というチャンネルが見つかりません")))?
        }
        parse::Parsed::Search(_) => unreachable!(),
    };
    let registered = channels::is_registered(&*state.db()?, &channel.id)?;
    Ok(ResolveResult::Channel { channel, registered })
}

// ── チャンネル登録 ───────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddChannelResult {
    pub channel: ChannelInfo,
    pub video_count: usize,
}

/// チャンネル ID・@ハンドル・URL のどれでも登録できる
#[tauri::command]
pub async fn channel_add(state: State<'_, AppState>, input: String) -> AppResult<AddChannelResult> {
    let yt = Yt::new(&state)?;
    let info = match parse::parse_input(&input) {
        parse::Parsed::Channel(id) => yt.channels(&[id]).await?.pop(),
        parse::Parsed::Handle(h) => Some(yt.channel_by_handle(&h).await?),
        parse::Parsed::Video { id, .. } => {
            // 動画ページの URL → 投稿者のチャンネル
            let v = yt.videos(&[id]).await?.pop().ok_or_else(|| AppError::Api("動画が見つかりません".into()))?;
            yt.channels(&[v.channel_id]).await?.pop()
        }
        parse::Parsed::CustomName(name) => yt
            .search(&name, &SearchOptions { kind: Some("channel".into()), max_results: Some(1), ..Default::default() })
            .await?
            .channels
            .into_iter()
            .next(),
        _ => return Err(AppError::Validation("チャンネルの URL・ID・@ハンドルを入力してください".into())),
    }
    .ok_or_else(|| AppError::Api("チャンネルが見つかりません".into()))?;

    channels::add(&*state.db()?, &info)?;
    let count = fetch_channel_videos(&yt, &state, &info.id, info.uploads_playlist_id.as_deref()).await?;
    channels::mark_checked(&*state.db()?, &info.id)?;
    Ok(AddChannelResult { channel: info, video_count: count })
}

/// 登録直後: RSS で最新 15 件 ＋ アップロード一覧の最初の 50 件
async fn fetch_channel_videos(yt: &Yt<'_>, state: &AppState, channel_id: &str, uploads: Option<&str>) -> AppResult<usize> {
    let mut ids: Vec<String> = match yt.feed(channel_id).await {
        Ok(entries) => entries.into_iter().map(|e| e.video_id).collect(),
        Err(e) => {
            log::warn!("feed failed for {channel_id}: {e}");
            vec![]
        }
    };
    if let Some(u) = uploads {
        if let Ok((videos, _)) = yt.playlist_page(u, None).await {
            ids.extend(videos.into_iter().map(|v| v.id));
        }
    }
    ids.sort();
    ids.dedup();
    let n = yt.ensure_videos(&ids).await?.len();
    let _ = state;
    Ok(n)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshResult {
    pub checked: usize,
    pub new_videos: usize,
    pub failed: usize,
}

/// 登録チャンネルの新着確認（RSS でクォータを使わない。新しい動画の詳細だけ取得）
#[tauri::command]
pub async fn channel_refresh(state: State<'_, AppState>, force: Option<bool>) -> AppResult<RefreshResult> {
    let interval = settings::load(&*state.db()?)?.fetch_interval_min as i64;
    let due = channels::due_for_check(&*state.db()?, interval, force.unwrap_or(false))?;
    if due.is_empty() {
        return Ok(RefreshResult { checked: 0, new_videos: 0, failed: 0 });
    }
    let yt = Yt::new(&state)?;
    let mut new_videos = 0;
    let mut failed = 0;
    // 6 チャンネルずつ並行して RSS を取得する
    for batch in due.chunks(6) {
        let feeds = join_all(batch.iter().map(|(id, _)| yt.feed(id))).await;
        for ((id, uploads), feed) in batch.iter().zip(feeds) {
            let ids: Vec<String> = match feed {
                Ok(entries) => {
                    // RSS の情報だけ先に保存する（長さなどは後で取得）
                    let videos: Vec<Video> = entries
                        .iter()
                        .map(|e| Video {
                            id: e.video_id.clone(),
                            channel_id: id.clone(),
                            channel_title: e.channel_title.clone(),
                            title: e.title.clone(),
                            thumbnail_url: Some(e.thumbnail_url.clone()),
                            duration_sec: None,
                            published_at: Some(e.published.clone()),
                            live_status: "none".into(),
                            is_short: false,
                            view_count: None,
                            watch_status: "unwatched".into(),
                            position_sec: 0.0,
                            progress: 0.0,
                            last_played_at: None,
                            favorite: false,
                        })
                        .collect();
                    let mut conn = state.db()?;
                    library::upsert_videos(&mut conn, &videos, false)?;
                    videos.into_iter().map(|v| v.id).collect()
                }
                Err(e) => {
                    log::warn!("feed failed for {id}: {e}");
                    // RSS が使えないときはアップロード一覧（1 ユニット）
                    match uploads {
                        Some(u) => match yt.playlist_page(u, None).await {
                            Ok((v, _)) => v.into_iter().map(|x| x.id).collect(),
                            Err(_) => {
                                failed += 1;
                                continue;
                            }
                        },
                        None => {
                            failed += 1;
                            continue;
                        }
                    }
                }
            };
            let missing = library::ids_missing_details(&*state.db()?, &ids)?;
            if !missing.is_empty() {
                new_videos += missing.len();
                yt.videos(&missing).await?;
            }
            channels::mark_checked(&*state.db()?, id)?;
        }
    }
    Ok(RefreshResult { checked: due.len(), new_videos, failed })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelPage {
    pub videos: Vec<Video>,
    pub next_page_token: Option<String>,
}

/// 過去の動画をさかのぼって取得（50 件で 1〜2 ユニット）
#[tauri::command]
pub async fn channel_fetch_more(state: State<'_, AppState>, id: String, page_token: Option<String>) -> AppResult<ChannelPage> {
    let uploads: Option<String> = {
        let conn = state.db()?;
        conn.query_row("SELECT uploads_playlist_id FROM channels WHERE id = ?1", [&id], |r| r.get(0))
            .map_err(|_| AppError::NotFound("チャンネル".into()))?
    };
    let uploads = uploads.unwrap_or_else(|| format!("UU{}", id.trim_start_matches("UC")));
    let (videos, next_page_token) = Yt::new(&state)?.playlist_page(&uploads, page_token.as_deref()).await?;
    Ok(ChannelPage { videos, next_page_token })
}

#[tauri::command]
pub async fn yt_channel_info(state: State<'_, AppState>, id: String) -> AppResult<ChannelInfo> {
    Yt::new(&state)?.channels(&[id]).await?.pop().ok_or_else(|| AppError::Api("チャンネルが見つかりません".into()))
}
