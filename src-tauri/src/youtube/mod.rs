//! YouTube Data API v3 クライアント。
//!
//! クォータ（1 日 10,000 ユニット）を無駄にしないための方針:
//! - 応答は `api_cache` に TTL 付きで保存し、同じリクエストはキャッシュから返す
//! - 消費量は `api_quota_log` に記録する（太平洋時間の日付で集計）
//! - 登録チャンネルの新着はクォータを使わない RSS で確認し、新しい動画の詳細だけ videos.list（50 件で 1 ユニット）で取る
//! - search.list（100 ユニット）は検索のときだけ使い、6 時間キャッシュする

pub mod parse;

use std::time::Duration;

use chrono::{Duration as ChronoDuration, Utc};
use futures_util::future::join_all;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::library::{self, channels::ChannelInfo, Video};
use crate::secrets::{self, SecretKind};
use crate::state::AppState;

const BASE: &str = "https://www.googleapis.com/youtube/v3";
pub const DAILY_QUOTA: i64 = 10_000;

const TTL_SEARCH: i64 = 6 * 3600;
const TTL_VIDEOS: i64 = 3600;
const TTL_CHART: i64 = 3600;
const TTL_CHANNEL: i64 = 24 * 3600;
const TTL_PLAYLIST: i64 = 3600;

pub struct Yt<'a> {
    state: &'a AppState,
    key: String,
    http: reqwest::Client,
    base: String,
    web_base: String,
}

fn http_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("StreamPlayer/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))
}

/// クォータは太平洋時間の 0 時（日本時間 16〜17 時）にリセットされる
pub fn quota_date() -> String {
    (Utc::now() - ChronoDuration::hours(8)).format("%Y-%m-%d").to_string()
}

pub fn quota_used_today(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COALESCE(SUM(units), 0) FROM api_quota_log WHERE quota_date = ?1",
        params![quota_date()],
        |r| r.get(0),
    )?)
}

pub fn purge_expired_cache(conn: &Connection) -> AppResult<()> {
    conn.execute("DELETE FROM api_cache WHERE expires_at < ?1", params![Utc::now().to_rfc3339()])?;
    Ok(())
}

fn net_err(e: reqwest::Error) -> AppError {
    if e.is_timeout() {
        AppError::Api("YouTube の応答がタイムアウトしました".into())
    } else if e.is_connect() {
        AppError::Api("YouTube に接続できません。インターネット接続を確認してください".into())
    } else {
        AppError::Api(format!("YouTube との通信に失敗しました: {e}"))
    }
}

fn api_err(status: reqwest::StatusCode, body: &str) -> AppError {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let reason = v.pointer("/error/errors/0/reason").and_then(Value::as_str).unwrap_or_default();
    let message = v.pointer("/error/message").and_then(Value::as_str).unwrap_or_default();
    let msg = match reason {
        "quotaExceeded" | "dailyLimitExceeded" => {
            "今日の YouTube API の利用上限に達しました。日本時間の 17 時ごろにリセットされます（登録チャンネルの再生はそのまま使えます）".to_string()
        }
        "keyInvalid" | "badRequest" if message.to_lowercase().contains("api key") => {
            "YouTube API キーが正しくありません。設定画面で確認してください".to_string()
        }
        "keyInvalid" => "YouTube API キーが正しくありません。設定画面で確認してください".to_string(),
        "accessNotConfigured" | "SERVICE_DISABLED" => {
            "YouTube Data API v3 が有効になっていません。Google Cloud で有効にしてください".to_string()
        }
        "ipRefererBlocked" | "forbidden" => "この API キーでは YouTube を利用できません（キーの制限を確認してください）".to_string(),
        "rateLimitExceeded" | "userRateLimitExceeded" => "短時間にリクエストしすぎました。少し待ってからお試しください".to_string(),
        _ => match status.as_u16() {
            400 if message.contains("API key not valid") => "YouTube API キーが正しくありません".to_string(),
            404 => "見つかりませんでした".to_string(),
            _ => format!("YouTube からエラーが返されました（{status}）{}", if message.is_empty() { String::new() } else { format!(": {message}") }),
        },
    };
    AppError::Api(msg)
}

fn thumb(snippet: &Value) -> Option<String> {
    ["medium", "high", "standard", "default"]
        .iter()
        .find_map(|k| snippet.pointer(&format!("/thumbnails/{k}/url")).and_then(Value::as_str))
        .map(String::from)
}

fn video_from_item(item: &Value) -> Option<Video> {
    let id = item["id"].as_str()?.to_string();
    let sn = &item["snippet"];
    let mut live_status = match sn["liveBroadcastContent"].as_str() {
        Some("live") => "live",
        Some("upcoming") => "upcoming",
        _ => "none",
    }
    .to_string();
    if live_status == "none" && item.pointer("/liveStreamingDetails/actualEndTime").is_some() {
        live_status = "completed".into();
    }
    let duration_sec = item.pointer("/contentDetails/duration").and_then(Value::as_str).and_then(parse::iso_duration_secs);
    Some(Video {
        id,
        channel_id: sn["channelId"].as_str().unwrap_or_default().to_string(),
        channel_title: sn["channelTitle"].as_str().unwrap_or_default().to_string(),
        title: sn["title"].as_str().unwrap_or_default().to_string(),
        thumbnail_url: thumb(sn),
        duration_sec,
        published_at: sn["publishedAt"].as_str().map(String::from),
        live_status,
        is_short: false,
        view_count: item.pointer("/statistics/viewCount").and_then(Value::as_str).and_then(|s| s.parse().ok()),
        watch_status: "unwatched".into(),
        position_sec: 0.0,
        progress: 0.0,
        last_played_at: None,
        favorite: false,
    })
}

fn channel_from_item(item: &Value) -> Option<ChannelInfo> {
    let sn = &item["snippet"];
    Some(ChannelInfo {
        id: item["id"].as_str()?.to_string(),
        title: sn["title"].as_str().unwrap_or_default().to_string(),
        handle: sn["customUrl"].as_str().filter(|h| h.starts_with('@')).map(|h| h.trim_start_matches('@').to_string()),
        thumbnail_url: thumb(sn),
        uploads_playlist_id: item.pointer("/contentDetails/relatedPlaylists/uploads").and_then(Value::as_str).map(String::from),
        description: sn["description"].as_str().unwrap_or_default().chars().take(500).collect(),
        subscriber_count: item.pointer("/statistics/subscriberCount").and_then(Value::as_str).and_then(|s| s.parse().ok()),
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistInfo {
    pub id: String,
    pub title: String,
    pub channel_title: String,
    pub thumbnail_url: Option<String>,
    pub item_count: Option<i64>,
    pub description: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub videos: Vec<Video>,
    pub channels: Vec<ChannelInfo>,
    pub playlists: Vec<PlaylistInfo>,
    pub next_page_token: Option<String>,
}

#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchOptions {
    /// video / live / channel / playlist
    pub kind: Option<String>,
    /// any / short（4 分未満）/ medium（4〜20 分）/ long（20 分以上）
    pub duration: Option<String>,
    /// relevance / date / viewCount
    pub order: Option<String>,
    pub page_token: Option<String>,
    pub max_results: Option<u32>,
    /// YouTube の動画カテゴリー ID
    pub category_id: Option<String>,
}

impl<'a> Yt<'a> {
    pub fn new(state: &'a AppState) -> AppResult<Self> {
        let key = secrets::get(SecretKind::Youtube)?.ok_or_else(|| {
            AppError::Validation("YouTube API キーが未設定です。設定画面から登録してください".into())
        })?;
        Ok(Self { state, key, http: http_client()?, base: BASE.into(), web_base: "https://www.youtube.com".into() })
    }

    /// テスト用: 接続先を差し替える
    #[cfg(test)]
    pub fn for_test(state: &'a AppState, base: &str) -> Self {
        Self { state, key: "test".into(), http: http_client().unwrap(), base: format!("{base}/youtube/v3"), web_base: base.into() }
    }

    /// API 呼び出し（キャッシュとクォータ記録つき）
    async fn get(&self, endpoint: &str, params: &[(&str, String)], cost: i64, ttl: i64) -> AppResult<Value> {
        let mut sorted: Vec<_> = params.iter().map(|(k, v)| format!("{k}={v}")).collect();
        sorted.sort();
        let cache_key = format!("{endpoint}?{}", sorted.join("&"));
        let now = Utc::now();
        {
            let conn = self.state.db()?;
            let hit: Option<String> = conn
                .query_row(
                    "SELECT response FROM api_cache WHERE cache_key = ?1 AND expires_at > ?2",
                    params![cache_key, now.to_rfc3339()],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(h) = hit {
                if let Ok(v) = serde_json::from_str(&h) {
                    return Ok(v);
                }
            }
        }

        let mut q: Vec<(&str, &str)> = params.iter().map(|(k, v)| (*k, v.as_str())).collect();
        q.push(("key", &self.key));
        let res = self.http.get(format!("{}/{endpoint}", self.base)).query(&q).send().await.map_err(net_err)?;
        let status = res.status();
        let body = res.text().await.map_err(net_err)?;
        {
            // 失敗したリクエストもクォータを消費する
            let conn = self.state.db()?;
            conn.execute(
                "INSERT INTO api_quota_log (quota_date, endpoint, units, at) VALUES (?1, ?2, ?3, ?4)",
                params![quota_date(), endpoint, cost, now.to_rfc3339()],
            )?;
        }
        if !status.is_success() {
            return Err(api_err(status, &body));
        }
        let v: Value = serde_json::from_str(&body)?;
        {
            let conn = self.state.db()?;
            conn.execute(
                "INSERT INTO api_cache (cache_key, response, fetched_at, expires_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(cache_key) DO UPDATE SET response=excluded.response, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at",
                params![cache_key, body, now.to_rfc3339(), (now + ChronoDuration::seconds(ttl)).to_rfc3339()],
            )?;
        }
        Ok(v)
    }

    /// 動画の詳細を取得して保存し、アプリ内の状態つきで返す（ID の順番を保つ）
    pub async fn videos(&self, ids: &[String]) -> AppResult<Vec<Video>> {
        let ids: Vec<String> = ids.iter().filter(|i| parse::is_video_id(i)).cloned().collect();
        for chunk in ids.chunks(50) {
            let v = self
                .get(
                    "videos",
                    &[("part", "snippet,contentDetails,liveStreamingDetails,statistics".into()), ("id", chunk.join(",")), ("hl", "ja".into())],
                    1,
                    TTL_VIDEOS,
                )
                .await?;
            let mut list: Vec<Video> = v["items"].as_array().into_iter().flatten().filter_map(video_from_item).collect();
            self.detect_shorts(&mut list).await;
            let mut conn = self.state.db()?;
            library::upsert_videos(&mut conn, &list, true)?;
        }
        let conn = self.state.db()?;
        library::videos_by_ids(&conn, &ids)
    }

    /// DB に詳細が無い動画だけ取得する
    pub async fn ensure_videos(&self, ids: &[String]) -> AppResult<Vec<Video>> {
        let missing = {
            let conn = self.state.db()?;
            library::ids_missing_details(&conn, ids)?
        };
        if !missing.is_empty() {
            self.videos(&missing).await?;
        }
        let conn = self.state.db()?;
        library::videos_by_ids(&conn, ids)
    }

    /// 3 分以下の動画がショートかどうかを /shorts/ID の応答で確かめる（クォータを使わない）
    async fn detect_shorts(&self, videos: &mut [Video]) {
        let client = match reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
        {
            Ok(c) => c,
            Err(_) => return,
        };
        let targets: Vec<usize> = videos
            .iter()
            .enumerate()
            .filter(|(_, v)| v.live_status == "none" && v.duration_sec.is_some_and(|d| d <= 180))
            .map(|(i, _)| i)
            .collect();
        let checks = targets.iter().map(|&i| {
            let url = format!("{}/shorts/{}", self.web_base, videos[i].id);
            let c = client.clone();
            async move { (i, c.head(url).send().await.map(|r| r.status().as_u16() == 200).unwrap_or(false)) }
        });
        for (i, is_short) in join_all(checks).await {
            videos[i].is_short = is_short;
        }
    }

    pub async fn search(&self, query: &str, o: &SearchOptions) -> AppResult<SearchResults> {
        let query = query.trim();
        if query.is_empty() {
            return Err(AppError::Validation("検索する言葉を入力してください".into()));
        }
        let kind = o.kind.as_deref().unwrap_or("video");
        let mut p: Vec<(&str, String)> = vec![
            ("part", "snippet".into()),
            ("q", query.chars().take(200).collect()),
            ("maxResults", o.max_results.unwrap_or(20).clamp(1, 50).to_string()),
            ("regionCode", "JP".into()),
            ("relevanceLanguage", "ja".into()),
        ];
        match kind {
            "live" => {
                p.push(("type", "video".into()));
                p.push(("eventType", "live".into()));
            }
            "channel" | "playlist" | "video" => p.push(("type", kind.into())),
            _ => return Err(AppError::Validation("検索の種類が正しくありません".into())),
        }
        if matches!(kind, "video" | "live") {
            if let Some(d) = o.duration.as_deref().filter(|d| matches!(*d, "short" | "medium" | "long")) {
                p.push(("videoDuration", d.into()));
            }
            if let Some(c) = &o.category_id {
                p.push(("videoCategoryId", c.clone()));
            }
        }
        if let Some(ord) = o.order.as_deref().filter(|x| matches!(*x, "relevance" | "date" | "viewCount")) {
            p.push(("order", ord.into()));
        }
        if let Some(t) = &o.page_token {
            p.push(("pageToken", t.clone()));
        }
        let v = self.get("search", &p, 100, TTL_SEARCH).await?;
        let items = v["items"].as_array().cloned().unwrap_or_default();
        let mut out = SearchResults { next_page_token: v["nextPageToken"].as_str().map(String::from), ..Default::default() };
        match kind {
            "channel" => {
                let ids: Vec<String> = items.iter().filter_map(|i| i.pointer("/id/channelId").and_then(Value::as_str).map(String::from)).collect();
                out.channels = self.channels(&ids).await?;
            }
            "playlist" => {
                out.playlists = items
                    .iter()
                    .filter_map(|i| {
                        Some(PlaylistInfo {
                            id: i.pointer("/id/playlistId")?.as_str()?.to_string(),
                            title: i["snippet"]["title"].as_str().unwrap_or_default().to_string(),
                            channel_title: i["snippet"]["channelTitle"].as_str().unwrap_or_default().to_string(),
                            thumbnail_url: thumb(&i["snippet"]),
                            item_count: None,
                            description: i["snippet"]["description"].as_str().unwrap_or_default().to_string(),
                        })
                    })
                    .collect();
            }
            _ => {
                let ids: Vec<String> = items.iter().filter_map(|i| i.pointer("/id/videoId").and_then(Value::as_str).map(String::from)).collect();
                out.videos = self.videos(&ids).await?;
            }
        }
        Ok(out)
    }

    /// 日本の急上昇（カテゴリー指定可）。1 ユニット
    pub async fn chart(&self, category_id: Option<&str>, max: u32) -> AppResult<Vec<Video>> {
        let mut p: Vec<(&str, String)> = vec![
            ("part", "snippet,contentDetails,liveStreamingDetails,statistics".into()),
            ("chart", "mostPopular".into()),
            ("regionCode", "JP".into()),
            ("hl", "ja".into()),
            ("maxResults", max.clamp(1, 50).to_string()),
        ];
        if let Some(c) = category_id {
            p.push(("videoCategoryId", c.into()));
        }
        let v = match self.get("videos", &p, 1, TTL_CHART).await {
            Ok(v) => v,
            // カテゴリーによっては急上昇が無い（404）
            Err(AppError::Api(m)) if m == "見つかりませんでした" => return Ok(vec![]),
            Err(e) => return Err(e),
        };
        let mut list: Vec<Video> = v["items"].as_array().into_iter().flatten().filter_map(video_from_item).collect();
        self.detect_shorts(&mut list).await;
        let ids: Vec<String> = list.iter().map(|x| x.id.clone()).collect();
        let mut conn = self.state.db()?;
        library::upsert_videos(&mut conn, &list, true)?;
        library::videos_by_ids(&conn, &ids)
    }

    pub async fn channels(&self, ids: &[String]) -> AppResult<Vec<ChannelInfo>> {
        let mut out = Vec::new();
        for chunk in ids.chunks(50) {
            let v = self
                .get("channels", &[("part", "snippet,contentDetails,statistics".into()), ("id", chunk.join(","))], 1, TTL_CHANNEL)
                .await?;
            let mut found: Vec<ChannelInfo> = v["items"].as_array().into_iter().flatten().filter_map(channel_from_item).collect();
            // 指定した順番に並べる
            found.sort_by_key(|c| chunk.iter().position(|x| *x == c.id).unwrap_or(usize::MAX));
            out.extend(found);
        }
        Ok(out)
    }

    pub async fn channel_by_handle(&self, handle: &str) -> AppResult<ChannelInfo> {
        let h = handle.trim_start_matches('@');
        let v = self
            .get("channels", &[("part", "snippet,contentDetails,statistics".into()), ("forHandle", format!("@{h}"))], 1, TTL_CHANNEL)
            .await?;
        v["items"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(channel_from_item)
            .ok_or_else(|| AppError::Api(format!("@{h} というチャンネルが見つかりません")))
    }

    pub async fn playlist_info(&self, id: &str) -> AppResult<PlaylistInfo> {
        let v = self.get("playlists", &[("part", "snippet,contentDetails".into()), ("id", id.into())], 1, TTL_PLAYLIST).await?;
        let item = v["items"].as_array().and_then(|a| a.first()).ok_or_else(|| AppError::Api("プレイリストが見つかりません（非公開の可能性があります）".into()))?;
        Ok(PlaylistInfo {
            id: id.to_string(),
            title: item["snippet"]["title"].as_str().unwrap_or_default().to_string(),
            channel_title: item["snippet"]["channelTitle"].as_str().unwrap_or_default().to_string(),
            thumbnail_url: thumb(&item["snippet"]),
            item_count: item.pointer("/contentDetails/itemCount").and_then(Value::as_i64),
            description: item["snippet"]["description"].as_str().unwrap_or_default().chars().take(500).collect(),
        })
    }

    /// プレイリスト（チャンネルのアップロード一覧を含む）の 1 ページ分。戻り値は (動画, 次ページ)
    pub async fn playlist_page(&self, id: &str, page_token: Option<&str>) -> AppResult<(Vec<Video>, Option<String>)> {
        let mut p: Vec<(&str, String)> = vec![("part", "contentDetails".into()), ("playlistId", id.into()), ("maxResults", "50".into())];
        if let Some(t) = page_token {
            p.push(("pageToken", t.into()));
        }
        let v = self.get("playlistItems", &p, 1, TTL_PLAYLIST).await?;
        let ids: Vec<String> = v["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|i| i.pointer("/contentDetails/videoId").and_then(Value::as_str).map(String::from))
            .collect();
        let videos = self.ensure_videos(&ids).await?;
        Ok((videos, v["nextPageToken"].as_str().map(String::from)))
    }

    /// チャンネルの RSS（クォータを使わない）。新しい順に最大 15 件
    pub async fn feed(&self, channel_id: &str) -> AppResult<Vec<parse::FeedEntry>> {
        let res = self
            .http
            .get(format!("{}/feeds/videos.xml", self.web_base))
            .query(&[("channel_id", channel_id)])
            .send()
            .await
            .map_err(net_err)?;
        if !res.status().is_success() {
            return Err(AppError::Api(format!("新着情報を取得できませんでした（{}）", res.status())));
        }
        Ok(parse::parse_feed(&res.text().await.map_err(net_err)?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_video_items() {
        let item = json!({
            "id": "dQw4w9WgXcQ",
            "snippet": {"channelId":"UC1","channelTitle":"c","title":"t","publishedAt":"2026-01-01T00:00:00Z",
                        "liveBroadcastContent":"none","thumbnails":{"medium":{"url":"m"},"default":{"url":"d"}}},
            "contentDetails": {"duration":"PT3M20S"},
            "liveStreamingDetails": {"actualEndTime":"x"},
            "statistics": {"viewCount":"123"}
        });
        let v = video_from_item(&item).unwrap();
        assert_eq!(v.duration_sec, Some(200));
        assert_eq!(v.live_status, "completed");
        assert_eq!(v.thumbnail_url.as_deref(), Some("m"));
        assert_eq!(v.view_count, Some(123));
    }

    #[test]
    fn maps_api_errors_to_japanese() {
        let quota = r#"{"error":{"errors":[{"reason":"quotaExceeded"}],"message":"x"}}"#;
        assert!(api_err(reqwest::StatusCode::FORBIDDEN, quota).to_string().contains("利用上限"));
        let bad = r#"{"error":{"errors":[{"reason":"badRequest"}],"message":"API key not valid. Please pass a valid API key."}}"#;
        assert!(api_err(reqwest::StatusCode::BAD_REQUEST, bad).to_string().contains("キーが正しくありません"));
    }

    #[test]
    fn parses_channel_handle() {
        let c = channel_from_item(&json!({"id":"UC1","snippet":{"title":"x","customUrl":"@abc"},"contentDetails":{"relatedPlaylists":{"uploads":"UU1"}}})).unwrap();
        assert_eq!(c.handle.as_deref(), Some("abc"));
        assert_eq!(c.uploads_playlist_id.as_deref(), Some("UU1"));
    }
}

/// 偽の YouTube サーバーに対する結合テスト。
/// `MOCK_YT_URL=http://127.0.0.1:18081 cargo test -- --ignored` で実行する。
#[cfg(test)]
mod integration {
    use super::*;

    fn state() -> AppState {
        AppState::new(crate::db::test_conn(), "/tmp".into(), "/tmp/x.db".into())
    }

    #[tokio::test]
    #[ignore]
    async fn search_caches_and_logs_quota() {
        let url = std::env::var("MOCK_YT_URL").unwrap();
        let st = state();
        let yt = Yt::for_test(&st, &url);
        let r = yt.search("lofi", &SearchOptions::default()).await.unwrap();
        assert_eq!(r.videos.len(), 2);
        assert!(r.videos.iter().any(|v| v.id == "sssssssssss" && v.is_short), "short detected via /shorts");
        assert!(r.videos.iter().any(|v| v.id == "aaaaaaaaaaa" && !v.is_short && v.duration_sec == Some(1800)));
        let used = quota_used_today(&st.db().unwrap()).unwrap();
        assert_eq!(used, 101);
        // 2 回目はキャッシュから（クォータが増えない）
        yt.search("lofi", &SearchOptions::default()).await.unwrap();
        assert_eq!(quota_used_today(&st.db().unwrap()).unwrap(), used);
    }

    #[tokio::test]
    #[ignore]
    async fn feed_and_handle_and_errors() {
        let url = std::env::var("MOCK_YT_URL").unwrap();
        let st = state();
        let yt = Yt::for_test(&st, &url);
        let feed = yt.feed("UC1").await.unwrap();
        assert_eq!(feed.len(), 1);
        let c = yt.channel_by_handle("test").await.unwrap();
        assert_eq!(c.uploads_playlist_id.as_deref(), Some("UU1"));
        let (videos, next) = yt.playlist_page("UU1", None).await.unwrap();
        assert_eq!(videos.len(), 2);
        assert!(next.is_none());
        let err = yt.search("quota", &SearchOptions::default()).await.unwrap_err();
        assert!(err.to_string().contains("利用上限"), "{err}");
    }
}
