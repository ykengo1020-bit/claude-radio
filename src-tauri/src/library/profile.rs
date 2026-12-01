//! AI ディレクター用の「視聴プロフィール」。
//! アプリ内のデータ（再生履歴・聴いた長さ・時間帯・チャンネル・カテゴリー・メモ・お気に入り・覚えた好み）を
//! AI が読みやすい形にまとめる。設定で AI に渡すかどうかを切り替えられる。

use chrono::{DateTime, Local, Timelike, Utc};
use rusqlite::{params, Connection};
use serde::Serialize;

use super::now;
use crate::error::{AppError, AppResult};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelStat {
    pub channel_id: String,
    pub title: String,
    pub plays: i64,
    pub listen_minutes: i64,
    /// 最後まで（視聴済み判定まで）聴いた割合 0〜1
    pub completion_rate: f64,
    /// 1 分未満で飛ばした割合 0〜1
    pub skip_rate: f64,
    pub registered: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryInfo {
    pub name: String,
    pub channels: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelNote {
    pub title: String,
    pub note: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub id: i64,
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasteProfile {
    pub total_plays: i64,
    pub total_listen_hours: f64,
    /// よく聴くチャンネル（直近 180 日）
    pub top_channels: Vec<ChannelStat>,
    /// よく飛ばすチャンネル
    pub skipped_channels: Vec<ChannelStat>,
    /// 時間帯ごとの再生回数（朝 5-11 / 昼 11-17 / 夕方〜夜 17-22 / 深夜 22-5）
    pub plays_by_time: [i64; 4],
    /// 長さごとの「しっかり聴いた」回数（10 分未満 / 10〜30 分 / 30 分以上）
    pub engaged_by_length: [i64; 3],
    pub recent_titles: Vec<String>,
    pub favorite_titles: Vec<String>,
    pub watch_later_titles: Vec<String>,
    pub in_progress_titles: Vec<String>,
    pub categories: Vec<CategoryInfo>,
    pub channel_notes: Vec<ChannelNote>,
    pub registered_channel_count: i64,
    pub unwatched_count: i64,
    pub memories: Vec<Memory>,
}

fn strings(conn: &Connection, sql: &str) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn build(conn: &Connection) -> AppResult<TasteProfile> {
    let since = (Utc::now() - chrono::Duration::days(180)).to_rfc3339();

    let (total_plays, listen_sec): (i64, f64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(listened_sec), 0) FROM play_history",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    let channel_sql = "SELECT v.channel_id, MAX(v.channel_title), COUNT(*), COALESCE(SUM(h.listened_sec), 0),
              AVG(CASE WHEN w.status = 'watched' THEN 1.0 ELSE 0.0 END),
              AVG(CASE WHEN h.listened_sec < 60 THEN 1.0 ELSE 0.0 END),
              EXISTS(SELECT 1 FROM channels c WHERE c.id = v.channel_id)
         FROM play_history h
         JOIN videos v ON v.id = h.video_id
         LEFT JOIN watch_status w ON w.video_id = v.id
        WHERE h.played_at >= ?1
        GROUP BY v.channel_id";
    let mut stmt = conn.prepare(channel_sql)?;
    let mut stats: Vec<ChannelStat> = stmt
        .query_map(params![since], |r| {
            Ok(ChannelStat {
                channel_id: r.get(0)?,
                title: r.get(1)?,
                plays: r.get(2)?,
                listen_minutes: (r.get::<_, f64>(3)? / 60.0).round() as i64,
                completion_rate: (r.get::<_, f64>(4)? * 100.0).round() / 100.0,
                skip_rate: (r.get::<_, f64>(5)? * 100.0).round() / 100.0,
                registered: r.get::<_, i64>(6)? != 0,
            })
        })?
        .collect::<Result<_, _>>()?;
    stats.sort_by(|a, b| b.listen_minutes.cmp(&a.listen_minutes).then(b.plays.cmp(&a.plays)));
    let skipped: Vec<ChannelStat> = stats
        .iter()
        .filter(|c| c.plays >= 3 && c.skip_rate >= 0.6)
        .map(|c| ChannelStat {
            channel_id: c.channel_id.clone(),
            title: c.title.clone(),
            plays: c.plays,
            listen_minutes: c.listen_minutes,
            completion_rate: c.completion_rate,
            skip_rate: c.skip_rate,
            registered: c.registered,
        })
        .take(8)
        .collect();
    stats.truncate(12);

    // 時間帯と長さの傾向
    let mut plays_by_time = [0i64; 4];
    let mut engaged_by_length = [0i64; 3];
    let mut stmt = conn.prepare(
        "SELECT h.played_at, h.listened_sec, v.duration_sec FROM play_history h JOIN videos v ON v.id = h.video_id WHERE h.played_at >= ?1",
    )?;
    let rows = stmt.query_map(params![since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?, r.get::<_, Option<i64>>(2)?)))?;
    for row in rows {
        let (at, listened, dur) = row?;
        if let Ok(t) = DateTime::parse_from_rfc3339(&at) {
            let h = t.with_timezone(&Local).hour();
            let i = match h {
                5..=10 => 0,
                11..=16 => 1,
                17..=21 => 2,
                _ => 3,
            };
            plays_by_time[i] += 1;
        }
        if let Some(d) = dur.filter(|d| *d > 0) {
            if listened >= (d as f64) * 0.5 {
                let i = if d < 600 {
                    0
                } else if d < 1800 {
                    1
                } else {
                    2
                };
                engaged_by_length[i] += 1;
            }
        }
    }

    let mut cat_stmt = conn.prepare("SELECT id, name FROM categories ORDER BY sort_order, id")?;
    let cats: Vec<(i64, String)> = cat_stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
    let mut categories = Vec::new();
    let mut ch_stmt = conn.prepare(
        "SELECT c.title FROM channels c JOIN channel_categories cc ON cc.channel_id = c.id WHERE cc.category_id = ?1 ORDER BY c.title",
    )?;
    for (id, name) in cats {
        let channels: Vec<String> = ch_stmt.query_map(params![id], |r| r.get(0))?.collect::<Result<_, _>>()?;
        categories.push(CategoryInfo { name, channels });
    }

    let mut note_stmt = conn.prepare("SELECT title, note FROM channels WHERE note <> '' ORDER BY title LIMIT 30")?;
    let channel_notes = note_stmt
        .query_map([], |r| Ok(ChannelNote { title: r.get(0)?, note: r.get::<_, String>(1)?.chars().take(200).collect() }))?
        .collect::<Result<_, _>>()?;

    Ok(TasteProfile {
        total_plays,
        total_listen_hours: (listen_sec / 3600.0 * 10.0).round() / 10.0,
        top_channels: stats,
        skipped_channels: skipped,
        plays_by_time,
        engaged_by_length,
        recent_titles: strings(
            conn,
            "SELECT v.title FROM play_history h JOIN videos v ON v.id = h.video_id
              GROUP BY h.video_id ORDER BY MAX(h.played_at) DESC LIMIT 25",
        )?,
        favorite_titles: strings(conn, "SELECT v.title FROM favorites f JOIN videos v ON v.id = f.video_id ORDER BY f.added_at DESC LIMIT 15")?,
        watch_later_titles: strings(
            conn,
            "SELECT v.title FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id JOIN videos v ON v.id = i.video_id
              WHERE p.system_key = 'watch_later' ORDER BY i.added_at DESC LIMIT 10",
        )?,
        in_progress_titles: strings(
            conn,
            "SELECT v.title FROM watch_status w JOIN videos v ON v.id = w.video_id WHERE w.status = 'in_progress'
              ORDER BY w.last_played_at DESC LIMIT 10",
        )?,
        categories,
        channel_notes,
        registered_channel_count: conn.query_row("SELECT COUNT(*) FROM channels", [], |r| r.get(0))?,
        unwatched_count: conn.query_row(
            "SELECT COUNT(*) FROM videos v LEFT JOIN watch_status w ON w.video_id = v.id
              WHERE v.channel_id IN (SELECT id FROM channels) AND COALESCE(w.status,'unwatched') = 'unwatched'
                AND v.live_status IN ('none','completed') AND v.is_short = 0",
            [],
            |r| r.get(0),
        )?,
        memories: memories(conn)?,
    })
}

// ── AI が覚えた好み ─────────────────────────────────────

pub const MAX_MEMORIES: i64 = 100;

pub fn memories(conn: &Connection) -> AppResult<Vec<Memory>> {
    let mut stmt = conn.prepare("SELECT id, content, created_at FROM ai_memories ORDER BY id")?;
    let rows = stmt.query_map([], |r| Ok(Memory { id: r.get(0)?, content: r.get(1)?, created_at: r.get(2)? }))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn add_memory(conn: &Connection, content: &str) -> AppResult<i64> {
    let c = content.trim();
    if c.is_empty() || c.chars().count() > 300 {
        return Err(AppError::Validation("覚える内容は 1〜300 文字にしてください".into()));
    }
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM ai_memories", [], |r| r.get(0))?;
    if count >= MAX_MEMORIES {
        return Err(AppError::Validation(format!("覚えられるのは {MAX_MEMORIES} 件までです。設定画面で整理してください")));
    }
    let dup: i64 = conn.query_row("SELECT COUNT(*) FROM ai_memories WHERE content = ?1", params![c], |r| r.get(0))?;
    if dup > 0 {
        return Ok(0);
    }
    conn.execute("INSERT INTO ai_memories (content, created_at) VALUES (?1, ?2)", params![c, now()])?;
    Ok(conn.last_insert_rowid())
}

/// 利用者の操作のみ（AI のツールには無い）
pub fn delete_memory(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM ai_memories WHERE id = ?1", params![id])?;
    Ok(())
}

/// 利用者の操作のみ
pub fn clear_memories(conn: &Connection) -> AppResult<()> {
    conn.execute("DELETE FROM ai_memories", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{sample, upsert_videos, watch};

    #[test]
    fn builds_profile_from_history() {
        let mut conn = crate::db::test_conn();
        conn.execute("INSERT INTO channels (id, title, url, added_at, note) VALUES ('UC1','Lofi','u','t','作業中に聴く')", []).unwrap();
        upsert_videos(&mut conn, &[sample("aaaaaaaaaaa", "UC1"), sample("bbbbbbbbbbb", "UC2")], true).unwrap();
        for _ in 0..3 {
            let h = watch::record_play(&conn, "aaaaaaaaaaa", "manual").unwrap();
            watch::update_listened(&conn, h, 500.0).unwrap();
        }
        for _ in 0..3 {
            let h = watch::record_play(&conn, "bbbbbbbbbbb", "radio").unwrap();
            watch::update_listened(&conn, h, 20.0).unwrap();
        }
        add_memory(&conn, "夜は静かな曲が好き").unwrap();
        assert_eq!(add_memory(&conn, "夜は静かな曲が好き").unwrap(), 0, "duplicate ignored");
        let p = build(&conn).unwrap();
        assert_eq!(p.total_plays, 6);
        assert_eq!(p.top_channels[0].channel_id, "UC1");
        assert!(p.top_channels[0].registered);
        assert_eq!(p.skipped_channels.len(), 1);
        assert_eq!(p.skipped_channels[0].channel_id, "UC2");
        assert_eq!(p.plays_by_time.iter().sum::<i64>(), 6);
        assert_eq!(p.engaged_by_length[1], 3); // 10 分の動画を 500 秒聴いた
        assert_eq!(p.channel_notes[0].note, "作業中に聴く");
        assert_eq!(p.memories.len(), 1);
        delete_memory(&conn, p.memories[0].id).unwrap();
        assert!(memories(&conn).unwrap().is_empty());
    }
}
