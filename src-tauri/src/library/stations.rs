//! ラジオ局（再生条件）と、登録チャンネルからの選曲

use rusqlite::{params, params_from_iter, types::Value as SqlValue, Connection};
use serde::{Deserialize, Serialize};

use super::{now, query_videos, Video};
use crate::error::{AppError, AppResult};

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StationConfig {
    /// all_channels / channels / category / search / genre / ai
    pub source: String,
    #[serde(default)]
    pub channel_ids: Vec<String>,
    #[serde(default)]
    pub category_ids: Vec<i64>,
    #[serde(default)]
    pub query: Option<String>,
    /// YouTube の動画カテゴリー ID（10 = 音楽 など）
    #[serde(default)]
    pub genre_id: Option<String>,
    /// AI 選局の指示
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default = "yes")]
    pub exclude_watched: bool,
    #[serde(default = "yes")]
    pub exclude_live: bool,
    #[serde(default = "yes")]
    pub exclude_shorts: bool,
    #[serde(default = "yes")]
    pub shuffle: bool,
    #[serde(default)]
    pub excluded_channel_ids: Vec<String>,
    #[serde(default)]
    pub min_duration: Option<i64>,
    #[serde(default)]
    pub max_duration: Option<i64>,
}

impl StationConfig {
    pub fn validate(&self) -> AppResult<()> {
        let ok = match self.source.as_str() {
            "all_channels" => true,
            "channels" => !self.channel_ids.is_empty(),
            "category" => !self.category_ids.is_empty(),
            "search" => self.query.as_deref().is_some_and(|q| !q.trim().is_empty()),
            "genre" => self.genre_id.is_some(),
            "ai" => self.prompt.as_deref().is_some_and(|q| !q.trim().is_empty()),
            _ => false,
        };
        if ok {
            Ok(())
        } else {
            Err(AppError::Validation("ラジオの条件が正しくありません".into()))
        }
    }
}

/// 登録チャンネルの動画から条件に合うものを選ぶ（YouTube API を使わない）
pub fn local_candidates(conn: &Connection, c: &StationConfig, exclude_ids: &[String], limit: i64) -> AppResult<Vec<Video>> {
    let mut w: Vec<String> = vec!["c.exclude_from_radio = 0".into()];
    let mut args: Vec<SqlValue> = Vec::new();
    let list = |n: usize| vec!["?"; n].join(",");
    match c.source.as_str() {
        "channels" => {
            w.push(format!("v.channel_id IN ({})", list(c.channel_ids.len())));
            args.extend(c.channel_ids.iter().map(|x| SqlValue::from(x.clone())));
            // 個別に選んだチャンネルは「ラジオから除外」設定より優先する
            w.remove(0);
        }
        "category" => {
            w.push(format!(
                "v.channel_id IN (SELECT channel_id FROM channel_categories WHERE category_id IN ({}))",
                list(c.category_ids.len())
            ));
            args.extend(c.category_ids.iter().map(|x| SqlValue::from(*x)));
        }
        "all_channels" => {}
        _ => return Err(AppError::Validation("このラジオは登録チャンネルから選曲しません".into())),
    }
    if c.exclude_watched {
        w.push("COALESCE(ws.status, 'unwatched') <> 'watched'".into());
    }
    if c.exclude_live {
        w.push("v.live_status IN ('none', 'completed')".into());
    } else {
        w.push("v.live_status <> 'upcoming'".into());
    }
    if c.exclude_shorts {
        w.push("v.is_short = 0".into());
    }
    if !c.excluded_channel_ids.is_empty() {
        w.push(format!("v.channel_id NOT IN ({})", list(c.excluded_channel_ids.len())));
        args.extend(c.excluded_channel_ids.iter().map(|x| SqlValue::from(x.clone())));
    }
    if let Some(m) = c.min_duration {
        w.push("v.duration_sec >= ?".into());
        args.push(m.into());
    }
    if let Some(m) = c.max_duration {
        w.push("v.duration_sec <= ?".into());
        args.push(m.into());
    }
    if !exclude_ids.is_empty() {
        w.push(format!("v.id NOT IN ({})", list(exclude_ids.len())));
        args.extend(exclude_ids.iter().map(|x| SqlValue::from(x.clone())));
    }
    let order = if c.shuffle { "RANDOM()" } else { "v.published_at DESC" };
    args.push(limit.clamp(1, 200).into());
    // VIDEO_SELECT の結合に加えて channels / watch_status を参照する
    let tail = format!(
        "JOIN channels c ON c.id = v.channel_id
         LEFT JOIN watch_status ws ON ws.video_id = v.id
         WHERE {} ORDER BY {order} LIMIT ?",
        w.join(" AND ")
    );
    query_videos(conn, &tail, params_from_iter(args))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Station {
    pub id: i64,
    pub name: String,
    pub config: StationConfig,
    pub created_at: String,
    pub last_played_at: Option<String>,
}

pub fn list(conn: &Connection) -> AppResult<Vec<Station>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, config, created_at, last_played_at FROM radio_stations ORDER BY COALESCE(last_played_at, created_at) DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get(3)?, r.get(4)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, name, cfg, created_at, last_played_at) = row?;
        if let Ok(config) = serde_json::from_str(&cfg) {
            out.push(Station { id, name, config, created_at, last_played_at });
        }
    }
    Ok(out)
}

fn kind_of(c: &StationConfig) -> &'static str {
    match c.source.as_str() {
        "all_channels" => "all_channels",
        "channels" => "channels",
        "category" => "category",
        "genre" => "genre",
        "ai" => "ai",
        _ => "custom",
    }
}

pub fn save(conn: &Connection, id: Option<i64>, name: &str, c: &StationConfig) -> AppResult<i64> {
    c.validate()?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 50 {
        return Err(AppError::Validation("ラジオ局の名前は 1〜50 文字で入力してください".into()));
    }
    let cfg = serde_json::to_string(c)?;
    match id {
        Some(id) => {
            conn.execute(
                "UPDATE radio_stations SET name = ?1, kind = ?2, config = ?3 WHERE id = ?4",
                params![name, kind_of(c), cfg, id],
            )?;
            Ok(id)
        }
        None => {
            conn.execute(
                "INSERT INTO radio_stations (name, kind, config, created_at) VALUES (?1, ?2, ?3, ?4)",
                params![name, kind_of(c), cfg, now()],
            )?;
            Ok(conn.last_insert_rowid())
        }
    }
}

pub fn touch(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("UPDATE radio_stations SET last_played_at = ?1 WHERE id = ?2", params![now(), id])?;
    Ok(())
}

/// 利用者の操作のみ
pub fn delete(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM radio_stations WHERE id = ?1", params![id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{sample, upsert_videos, watch};

    fn cfg(source: &str) -> StationConfig {
        serde_json::from_value(serde_json::json!({ "source": source })).unwrap()
    }

    #[test]
    fn local_candidates_respect_filters() {
        let mut conn = crate::db::test_conn();
        for (id, ex) in [("UC1", 0), ("UC2", 0), ("UC3", 1)] {
            conn.execute(
                "INSERT INTO channels (id, title, url, added_at, exclude_from_radio) VALUES (?1,'t','u','x',?2)",
                params![id, ex],
            )
            .unwrap();
        }
        let mut short = sample("sssssssssss", "UC1");
        short.is_short = true;
        let mut live = sample("lllllllllll", "UC2");
        live.live_status = "live".into();
        upsert_videos(
            &mut conn,
            &[sample("aaaaaaaaaaa", "UC1"), sample("bbbbbbbbbbb", "UC2"), sample("ccccccccccc", "UC3"), short, live, sample("zzzzzzzzzzz", "UC9")],
            true,
        )
        .unwrap();
        watch::set_status(&mut conn, &["bbbbbbbbbbb".into()], "watched").unwrap();

        let mut ids: Vec<String> = local_candidates(&conn, &cfg("all_channels"), &[], 50).unwrap().into_iter().map(|v| v.id).collect();
        ids.sort();
        assert_eq!(ids, ["aaaaaaaaaaa"]); // 視聴済み・ショート・ライブ・除外チャンネル・未登録は入らない

        let mut c = cfg("channels");
        c.channel_ids = vec!["UC3".into()];
        assert_eq!(local_candidates(&conn, &c, &[], 50).unwrap().len(), 1, "explicit channel overrides exclusion");

        let mut c = cfg("all_channels");
        c.exclude_watched = false;
        c.exclude_live = false;
        c.exclude_shorts = false;
        assert_eq!(local_candidates(&conn, &c, &["aaaaaaaaaaa".into()], 50).unwrap().len(), 3);
    }

    #[test]
    fn station_crud() {
        let conn = crate::db::test_conn();
        assert!(save(&conn, None, "x", &cfg("search")).is_err());
        let mut c = cfg("search");
        c.query = Some("lofi".into());
        let id = save(&conn, None, "作業用", &c).unwrap();
        touch(&conn, id).unwrap();
        assert_eq!(list(&conn).unwrap()[0].config.query.as_deref(), Some("lofi"));
        delete(&conn, id).unwrap();
        assert!(list(&conn).unwrap().is_empty());
    }
}
