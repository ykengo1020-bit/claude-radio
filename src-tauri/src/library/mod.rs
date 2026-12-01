//! 動画・チャンネル・視聴状態・キューなど、アプリ内のデータ（SQLite）。
//! YouTube から取得した動画は必ず `videos` に保存し、他のテーブルはそれを参照する。

pub mod channels;
pub mod playlists;
pub mod profile;
pub mod queue;
pub mod stations;
pub mod watch;

use std::collections::HashMap;

use chrono::Utc;
use rusqlite::{params, params_from_iter, Connection, Row};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;

pub fn now() -> String {
    Utc::now().to_rfc3339()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    pub id: String,
    pub channel_id: String,
    #[serde(default)]
    pub channel_title: String,
    pub title: String,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<i64>,
    #[serde(default)]
    pub published_at: Option<String>,
    /// none / live / upcoming / completed
    #[serde(default = "default_live")]
    pub live_status: String,
    #[serde(default)]
    pub is_short: bool,
    #[serde(default)]
    pub view_count: Option<i64>,
    // ── アプリ内の状態（読み取り時に結合） ──
    #[serde(default = "default_status")]
    pub watch_status: String,
    #[serde(default)]
    pub position_sec: f64,
    #[serde(default)]
    pub progress: f64,
    #[serde(default)]
    pub last_played_at: Option<String>,
    #[serde(default)]
    pub favorite: bool,
}

fn default_live() -> String {
    "none".into()
}
fn default_status() -> String {
    "unwatched".into()
}

/// 動画を読むときの共通 SELECT（watch_status と favorites を結合）
pub const VIDEO_SELECT: &str = "SELECT v.id, v.channel_id, v.channel_title, v.title, v.thumbnail_url, v.duration_sec,
        v.published_at, v.live_status, v.is_short, v.view_count,
        COALESCE(w.status, 'unwatched'), COALESCE(w.position_sec, 0), COALESCE(w.progress, 0), w.last_played_at,
        (f.video_id IS NOT NULL)
   FROM videos v
   LEFT JOIN watch_status w ON w.video_id = v.id
   LEFT JOIN favorites f ON f.video_id = v.id";

pub fn video_from_row(r: &Row<'_>) -> rusqlite::Result<Video> {
    Ok(Video {
        id: r.get(0)?,
        channel_id: r.get(1)?,
        channel_title: r.get(2)?,
        title: r.get(3)?,
        thumbnail_url: r.get(4)?,
        duration_sec: r.get(5)?,
        published_at: r.get(6)?,
        live_status: r.get(7)?,
        is_short: r.get::<_, i64>(8)? != 0,
        view_count: r.get(9)?,
        watch_status: r.get(10)?,
        position_sec: r.get(11)?,
        progress: r.get(12)?,
        last_played_at: r.get(13)?,
        favorite: r.get::<_, i64>(14)? != 0,
    })
}

/// 任意の WHERE / ORDER BY / LIMIT を付けて動画を読む
pub fn query_videos<P: rusqlite::Params>(conn: &Connection, tail: &str, p: P) -> AppResult<Vec<Video>> {
    let sql = format!("{VIDEO_SELECT} {tail}");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(p, video_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// 動画を保存する。詳細（長さなど）が無い情報（RSS 由来）で既存の詳細を消さない。
pub fn upsert_videos(conn: &mut Connection, videos: &[Video], with_details: bool) -> AppResult<()> {
    let tx = conn.transaction()?;
    let now = now();
    {
        let mut stmt = tx.prepare(
            "INSERT INTO videos (id, channel_id, channel_title, title, thumbnail_url, duration_sec, published_at,
                                 live_status, is_short, view_count, fetched_at, details_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
               channel_id    = excluded.channel_id,
               channel_title = CASE WHEN excluded.channel_title <> '' THEN excluded.channel_title ELSE videos.channel_title END,
               title         = excluded.title,
               thumbnail_url = COALESCE(excluded.thumbnail_url, videos.thumbnail_url),
               duration_sec  = CASE WHEN excluded.details_at IS NOT NULL THEN excluded.duration_sec ELSE videos.duration_sec END,
               published_at  = COALESCE(excluded.published_at, videos.published_at),
               live_status   = CASE WHEN excluded.details_at IS NOT NULL THEN excluded.live_status ELSE videos.live_status END,
               is_short      = CASE WHEN excluded.details_at IS NOT NULL THEN excluded.is_short ELSE videos.is_short END,
               view_count    = COALESCE(excluded.view_count, videos.view_count),
               fetched_at    = excluded.fetched_at,
               details_at    = COALESCE(excluded.details_at, videos.details_at)",
        )?;
        for v in videos {
            stmt.execute(params![
                v.id,
                v.channel_id,
                v.channel_title,
                v.title,
                v.thumbnail_url,
                v.duration_sec,
                v.published_at,
                v.live_status,
                v.is_short as i64,
                v.view_count,
                now,
                with_details.then_some(&now),
            ])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// ID の順番を保ったまま動画を読む（存在しない ID は飛ばす）
pub fn videos_by_ids(conn: &Connection, ids: &[String]) -> AppResult<Vec<Video>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let found = query_videos(conn, &format!("WHERE v.id IN ({placeholders})"), params_from_iter(ids.iter()))?;
    let mut map: HashMap<String, Video> = found.into_iter().map(|v| (v.id.clone(), v)).collect();
    Ok(ids.iter().filter_map(|id| map.remove(id)).collect())
}

/// 詳細（長さ・ライブ判定）をまだ取得していない動画 ID
pub fn ids_missing_details(conn: &Connection, ids: &[String]) -> AppResult<Vec<String>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let mut stmt =
        conn.prepare(&format!("SELECT id FROM videos WHERE id IN ({placeholders}) AND details_at IS NOT NULL"))?;
    let have: std::collections::HashSet<String> =
        stmt.query_map(params_from_iter(ids.iter()), |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(ids.iter().filter(|id| !have.contains(*id)).cloned().collect())
}

#[cfg(test)]
pub fn sample(id: &str, channel: &str) -> Video {
    Video {
        id: id.into(),
        channel_id: channel.into(),
        channel_title: format!("ch-{channel}"),
        title: format!("title-{id}"),
        thumbnail_url: None,
        duration_sec: Some(600),
        published_at: Some("2026-11-01T00:00:00Z".into()),
        live_status: "none".into(),
        is_short: false,
        view_count: None,
        watch_status: "unwatched".into(),
        position_sec: 0.0,
        progress: 0.0,
        last_played_at: None,
        favorite: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rss_upsert_does_not_erase_details() {
        let mut conn = crate::db::test_conn();
        let v = sample("aaaaaaaaaaa", "UC1");
        upsert_videos(&mut conn, std::slice::from_ref(&v), true).unwrap();
        let mut rss = v.clone();
        rss.duration_sec = None;
        rss.title = "new title".into();
        upsert_videos(&mut conn, &[rss], false).unwrap();
        let got = videos_by_ids(&conn, std::slice::from_ref(&v.id)).unwrap();
        assert_eq!(got[0].duration_sec, Some(600));
        assert_eq!(got[0].title, "new title");
        assert!(ids_missing_details(&conn, &[v.id.clone(), "bbbbbbbbbbb".into()]).unwrap() == vec!["bbbbbbbbbbb".to_string()]);
    }
}
