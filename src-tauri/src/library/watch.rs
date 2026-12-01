//! 視聴状態・再生位置・再生履歴

use rusqlite::{params, params_from_iter, types::Value as SqlValue, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{now, query_videos, Video, VIDEO_SELECT};
use crate::error::{AppError, AppResult};

/// これ未満の再生では「視聴途中」にしない（開いただけでは状態を変えない）
pub const MIN_PROGRESS_SEC: f64 = 10.0;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProgressResult {
    pub status: String,
    pub progress: f64,
}

/// 再生位置を保存し、視聴状態を自動判定する。
/// `threshold` は視聴済みにする割合（0.5〜1.0）
pub fn save_progress(
    conn: &Connection,
    video_id: &str,
    position: f64,
    duration: f64,
    threshold: f64,
) -> AppResult<ProgressResult> {
    let live: Option<String> =
        conn.query_row("SELECT live_status FROM videos WHERE id = ?1", params![video_id], |r| r.get(0)).optional()?;
    let Some(live) = live else {
        return Err(AppError::NotFound(format!("動画 {video_id}")));
    };
    let current: Option<String> = conn
        .query_row("SELECT status FROM watch_status WHERE video_id = ?1", params![video_id], |r| r.get(0))
        .optional()?;
    let now = now();

    // 開いてすぐ閉じた動画（誤クリックなど）は何も記録しない
    if current.is_none() && position < MIN_PROGRESS_SEC {
        return Ok(ProgressResult { status: "unwatched".into(), progress: 0.0 });
    }

    // ライブ配信は再生位置・視聴率を持たない
    if live == "live" || live == "upcoming" || duration <= 0.0 {
        conn.execute(
            "INSERT INTO watch_status (video_id, status, last_played_at, updated_at) VALUES (?1, 'unwatched', ?2, ?2)
             ON CONFLICT(video_id) DO UPDATE SET last_played_at = ?2, updated_at = ?2",
            params![video_id, now],
        )?;
        return Ok(ProgressResult { status: current.unwrap_or_else(|| "unwatched".into()), progress: 0.0 });
    }

    let position = position.clamp(0.0, duration);
    let progress = (position / duration).clamp(0.0, 1.0);
    let status = if current.as_deref() == Some("watched") || progress >= threshold {
        "watched"
    } else if position >= MIN_PROGRESS_SEC {
        "in_progress"
    } else {
        current.as_deref().unwrap_or("unwatched")
    };
    conn.execute(
        "INSERT INTO watch_status (video_id, status, position_sec, duration_sec, progress, last_played_at, watched_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, CASE WHEN ?2 = 'watched' THEN ?6 END, ?6)
         ON CONFLICT(video_id) DO UPDATE SET
           status = ?2, position_sec = ?3, duration_sec = ?4,
           progress = MAX(?5, CASE WHEN watch_status.status = 'watched' THEN watch_status.progress ELSE 0 END),
           last_played_at = ?6,
           watched_at = CASE WHEN ?2 = 'watched' THEN COALESCE(watch_status.watched_at, ?6) ELSE watch_status.watched_at END,
           updated_at = ?6",
        params![video_id, status, position, duration, progress, now],
    )?;
    Ok(ProgressResult { status: status.into(), progress })
}

/// 最後まで再生された
pub fn mark_ended(conn: &Connection, video_id: &str) -> AppResult<()> {
    let now = now();
    conn.execute(
        "INSERT INTO watch_status (video_id, status, progress, last_played_at, watched_at, updated_at)
         VALUES (?1, 'watched', 1, ?2, ?2, ?2)
         ON CONFLICT(video_id) DO UPDATE SET status = 'watched', progress = 1, position_sec = 0,
           last_played_at = ?2, watched_at = COALESCE(watch_status.watched_at, ?2), updated_at = ?2",
        params![video_id, now],
    )?;
    Ok(())
}

/// 一括で状態を変える（利用者の操作）。in_progress は自動判定のみ
pub fn set_status(conn: &mut Connection, ids: &[String], status: &str) -> AppResult<usize> {
    if !matches!(status, "watched" | "unwatched") {
        return Err(AppError::Validation("状態が正しくありません".into()));
    }
    let now = now();
    let tx = conn.transaction()?;
    for id in ids {
        if status == "watched" {
            tx.execute(
                "INSERT INTO watch_status (video_id, status, progress, watched_at, updated_at) VALUES (?1, 'watched', 1, ?2, ?2)
                 ON CONFLICT(video_id) DO UPDATE SET status='watched', progress=1, position_sec=0,
                   watched_at=COALESCE(watch_status.watched_at, ?2), updated_at=?2",
                params![id, now],
            )?;
        } else {
            tx.execute(
                "INSERT INTO watch_status (video_id, status, updated_at) VALUES (?1, 'unwatched', ?2)
                 ON CONFLICT(video_id) DO UPDATE SET status='unwatched', progress=0, position_sec=0, watched_at=NULL, updated_at=?2",
                params![id, now],
            )?;
        }
    }
    tx.commit()?;
    Ok(ids.len())
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WatchFilter {
    pub status: Option<String>,
    pub channel_id: Option<String>,
    pub category_id: Option<i64>,
    pub min_duration: Option<i64>,
    pub max_duration: Option<i64>,
    /// ISO 日時。これ以降に投稿された動画
    pub published_after: Option<String>,
    /// last_played / published / duration
    pub sort: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// 視聴状況画面の対象: 登録チャンネルの動画、または一度でも状態を持った動画
const TRACKED: &str = "(v.channel_id IN (SELECT id FROM channels) OR w.video_id IS NOT NULL)";

fn filter_sql(f: &WatchFilter, args: &mut Vec<SqlValue>) -> String {
    let mut w = vec![TRACKED.to_string(), "v.live_status <> 'upcoming'".to_string()];
    if let Some(s) = &f.status {
        w.push("COALESCE(w.status, 'unwatched') = ?".into());
        args.push(s.clone().into());
        if s == "unwatched" {
            w.push("v.live_status <> 'live'".into());
        }
    }
    if let Some(c) = &f.channel_id {
        w.push("v.channel_id = ?".into());
        args.push(c.clone().into());
    }
    if let Some(c) = f.category_id {
        w.push("v.channel_id IN (SELECT channel_id FROM channel_categories WHERE category_id = ?)".into());
        args.push(c.into());
    }
    if let Some(m) = f.min_duration {
        w.push("v.duration_sec >= ?".into());
        args.push(m.into());
    }
    if let Some(m) = f.max_duration {
        w.push("v.duration_sec <= ?".into());
        args.push(m.into());
    }
    if let Some(p) = &f.published_after {
        w.push("v.published_at >= ?".into());
        args.push(p.clone().into());
    }
    format!("WHERE {}", w.join(" AND "))
}

pub fn list(conn: &Connection, f: &WatchFilter) -> AppResult<Vec<Video>> {
    let mut args = Vec::new();
    let where_ = filter_sql(f, &mut args);
    let order = match f.sort.as_deref() {
        Some("published") => "v.published_at DESC",
        Some("duration") => "v.duration_sec DESC",
        Some("last_played") => "w.last_played_at DESC NULLS LAST, v.published_at DESC",
        _ => match f.status.as_deref() {
            Some("unwatched") => "v.published_at DESC",
            _ => "w.last_played_at DESC NULLS LAST, v.published_at DESC",
        },
    };
    args.push(f.limit.unwrap_or(60).clamp(1, 500).into());
    args.push(f.offset.unwrap_or(0).max(0).into());
    query_videos(conn, &format!("{where_} ORDER BY {order} LIMIT ? OFFSET ?"), params_from_iter(args))
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WatchCounts {
    pub unwatched: i64,
    pub in_progress: i64,
    pub watched: i64,
}

pub fn counts(conn: &Connection, f: &WatchFilter) -> AppResult<WatchCounts> {
    let mut out = WatchCounts { unwatched: 0, in_progress: 0, watched: 0 };
    for s in ["unwatched", "in_progress", "watched"] {
        let mut args = Vec::new();
        let ff = WatchFilter { status: Some(s.into()), ..clone_filter(f) };
        let where_ = filter_sql(&ff, &mut args);
        let n: i64 = conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM videos v LEFT JOIN watch_status w ON w.video_id = v.id {where_}"
            ),
            params_from_iter(args),
            |r| r.get(0),
        )?;
        match s {
            "unwatched" => out.unwatched = n,
            "in_progress" => out.in_progress = n,
            _ => out.watched = n,
        }
    }
    Ok(out)
}

fn clone_filter(f: &WatchFilter) -> WatchFilter {
    WatchFilter {
        status: f.status.clone(),
        channel_id: f.channel_id.clone(),
        category_id: f.category_id,
        min_duration: f.min_duration,
        max_duration: f.max_duration,
        published_after: f.published_after.clone(),
        sort: None,
        limit: None,
        offset: None,
    }
}

// ── 再生履歴 ─────────────────────────────────────────────

pub fn record_play(conn: &Connection, video_id: &str, source: &str) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO play_history (video_id, played_at, listened_sec, source) VALUES (?1, ?2, 0, ?3)",
        params![video_id, now(), source],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn update_listened(conn: &Connection, history_id: i64, listened_sec: f64) -> AppResult<()> {
    conn.execute(
        "UPDATE play_history SET listened_sec = MAX(listened_sec, ?1) WHERE id = ?2",
        params![listened_sec, history_id],
    )?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: i64,
    pub played_at: String,
    pub listened_sec: f64,
    pub source: String,
    pub video: Video,
}

pub fn history(conn: &Connection, limit: i64, offset: i64) -> AppResult<Vec<HistoryEntry>> {
    let sql = format!(
        "SELECT h.id, h.played_at, h.listened_sec, h.source, x.* FROM play_history h
         JOIN ({VIDEO_SELECT}) x ON x.id = h.video_id
         ORDER BY h.played_at DESC LIMIT ?1 OFFSET ?2"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![limit.clamp(1, 500), offset.max(0)], |r| {
        Ok(HistoryEntry {
            id: r.get(0)?,
            played_at: r.get(1)?,
            listened_sec: r.get(2)?,
            source: r.get(3)?,
            video: super::Video {
                id: r.get(4)?,
                channel_id: r.get(5)?,
                channel_title: r.get(6)?,
                title: r.get(7)?,
                thumbnail_url: r.get(8)?,
                duration_sec: r.get(9)?,
                published_at: r.get(10)?,
                live_status: r.get(11)?,
                is_short: r.get::<_, i64>(12)? != 0,
                view_count: r.get(13)?,
                watch_status: r.get(14)?,
                position_sec: r.get(15)?,
                progress: r.get(16)?,
                last_played_at: r.get(17)?,
                favorite: r.get::<_, i64>(18)? != 0,
            },
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// 最近再生した動画（重複なし）
pub fn recent_videos(conn: &Connection, limit: i64) -> AppResult<Vec<Video>> {
    query_videos(
        conn,
        "WHERE v.id IN (SELECT video_id FROM play_history GROUP BY video_id ORDER BY MAX(played_at) DESC LIMIT ?1)
         ORDER BY (SELECT MAX(played_at) FROM play_history h WHERE h.video_id = v.id) DESC",
        params![limit],
    )
}

/// 履歴の 1 件を削除する（利用者の操作のみ）
pub fn remove_history_entry(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM play_history WHERE id = ?1", params![id])?;
    Ok(())
}

/// 動画を履歴から消す（誤って再生したとき用）。
/// 再生履歴をすべて消し、視聴済みでなければ視聴状態（途中の再生位置）も消す。
pub fn forget_video(conn: &mut Connection, video_id: &str) -> AppResult<usize> {
    let tx = conn.transaction()?;
    let n = tx.execute("DELETE FROM play_history WHERE video_id = ?1", params![video_id])?;
    tx.execute("DELETE FROM watch_status WHERE video_id = ?1 AND status <> 'watched'", params![video_id])?;
    tx.execute("UPDATE watch_status SET last_played_at = NULL WHERE video_id = ?1", params![video_id])?;
    tx.commit()?;
    Ok(n)
}

pub fn clear_history(conn: &Connection) -> AppResult<()> {
    conn.execute("DELETE FROM play_history", [])?;
    Ok(())
}

// ── ホーム ───────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeed {
    pub continue_watching: Vec<Video>,
    pub new_from_channels: Vec<Video>,
    pub unwatched: Vec<Video>,
    pub recent: Vec<Video>,
    pub favorites: Vec<Video>,
}

pub fn home(conn: &Connection) -> AppResult<HomeFeed> {
    Ok(HomeFeed {
        continue_watching: list(conn, &WatchFilter { status: Some("in_progress".into()), limit: Some(12), ..Default::default() })?,
        new_from_channels: query_videos(
            conn,
            "WHERE v.channel_id IN (SELECT id FROM channels) AND v.live_status <> 'upcoming' AND v.is_short = 0
             ORDER BY v.published_at DESC LIMIT 16",
            [],
        )?,
        unwatched: list(
            conn,
            &WatchFilter { status: Some("unwatched".into()), sort: Some("published".into()), limit: Some(16), ..Default::default() },
        )?
        .into_iter()
        .filter(|v| !v.is_short)
        .collect(),
        recent: recent_videos(conn, 16)?,
        favorites: query_videos(conn, "WHERE f.video_id IS NOT NULL ORDER BY f.added_at DESC LIMIT 16", [])?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{sample, upsert_videos, videos_by_ids};

    #[test]
    fn opening_does_not_mark_watched_and_threshold_works() {
        let mut conn = crate::db::test_conn();
        upsert_videos(&mut conn, &[sample("aaaaaaaaaaa", "UC1")], true).unwrap();
        // 5 秒だけ再生 → 状態は変わらない
        assert_eq!(save_progress(&conn, "aaaaaaaaaaa", 5.0, 600.0, 0.9).unwrap().status, "unwatched");
        // 2 分 → 視聴途中
        assert_eq!(save_progress(&conn, "aaaaaaaaaaa", 120.0, 600.0, 0.9).unwrap().status, "in_progress");
        let v = &videos_by_ids(&conn, &["aaaaaaaaaaa".into()]).unwrap()[0];
        assert_eq!(v.position_sec, 120.0);
        // 90% → 視聴済み
        assert_eq!(save_progress(&conn, "aaaaaaaaaaa", 545.0, 600.0, 0.9).unwrap().status, "watched");
        // 見返しても視聴済みのまま
        assert_eq!(save_progress(&conn, "aaaaaaaaaaa", 30.0, 600.0, 0.9).unwrap().status, "watched");
        // 未視聴に戻す
        set_status(&mut conn, &["aaaaaaaaaaa".into()], "unwatched").unwrap();
        let v = &videos_by_ids(&conn, &["aaaaaaaaaaa".into()]).unwrap()[0];
        assert_eq!((v.watch_status.as_str(), v.position_sec), ("unwatched", 0.0));
    }

    #[test]
    fn accidental_click_leaves_no_trace_and_can_be_forgotten() {
        let mut conn = crate::db::test_conn();
        upsert_videos(&mut conn, &[sample("aaaaaaaaaaa", "UC9")], true).unwrap();
        save_progress(&conn, "aaaaaaaaaaa", 3.0, 600.0, 0.9).unwrap();
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM watch_status", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "short play must not create a watch row");
        // 誤って 1 分再生してしまった → 履歴から消す
        save_progress(&conn, "aaaaaaaaaaa", 60.0, 600.0, 0.9).unwrap();
        record_play(&conn, "aaaaaaaaaaa", "manual").unwrap();
        assert_eq!(forget_video(&mut conn, "aaaaaaaaaaa").unwrap(), 1);
        assert!(history(&conn, 10, 0).unwrap().is_empty());
        assert_eq!(counts(&conn, &WatchFilter::default()).unwrap().in_progress, 0);
    }

    #[test]
    fn lists_and_counts_tracked_videos() {
        let mut conn = crate::db::test_conn();
        conn.execute("INSERT INTO channels (id, title, url, added_at) VALUES ('UC1','c','u','t')", []).unwrap();
        upsert_videos(
            &mut conn,
            &[sample("aaaaaaaaaaa", "UC1"), sample("bbbbbbbbbbb", "UC1"), sample("ccccccccccc", "UC9")],
            true,
        )
        .unwrap();
        save_progress(&conn, "bbbbbbbbbbb", 60.0, 600.0, 0.9).unwrap();
        let c = counts(&conn, &WatchFilter::default()).unwrap();
        // UC9 は未登録・未再生なので対象外
        assert_eq!(c, WatchCounts { unwatched: 1, in_progress: 1, watched: 0 });
        let h = record_play(&conn, "bbbbbbbbbbb", "manual").unwrap();
        update_listened(&conn, h, 42.0).unwrap();
        assert_eq!(history(&conn, 10, 0).unwrap()[0].listened_sec, 42.0);
        let feed = home(&conn).unwrap();
        assert_eq!(feed.continue_watching.len(), 1);
        assert_eq!(feed.new_from_channels.len(), 2);
    }
}
