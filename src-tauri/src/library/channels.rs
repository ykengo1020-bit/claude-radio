//! アプリ独自のチャンネル登録とカテゴリー（YouTube の登録とは独立）

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{now, query_videos, Video};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInfo {
    pub id: String,
    pub title: String,
    pub handle: Option<String>,
    pub thumbnail_url: Option<String>,
    pub uploads_playlist_id: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub subscriber_count: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub title: String,
    pub handle: Option<String>,
    pub thumbnail_url: Option<String>,
    pub url: String,
    pub uploads_playlist_id: Option<String>,
    pub description: String,
    pub note: String,
    pub added_at: String,
    pub last_checked_at: Option<String>,
    pub exclude_from_radio: bool,
    pub category_ids: Vec<i64>,
    pub video_count: i64,
    pub unwatched_count: i64,
    pub latest_video: Option<Video>,
}

pub fn channel_url(id: &str, handle: Option<&str>) -> String {
    match handle {
        Some(h) if !h.is_empty() => format!("https://www.youtube.com/@{}", h.trim_start_matches('@')),
        _ => format!("https://www.youtube.com/channel/{id}"),
    }
}

pub fn is_registered(conn: &Connection, id: &str) -> AppResult<bool> {
    Ok(conn.query_row("SELECT 1 FROM channels WHERE id = ?1", params![id], |_| Ok(())).optional()?.is_some())
}

/// 登録（既にあれば情報だけ更新）
pub fn add(conn: &Connection, c: &ChannelInfo) -> AppResult<()> {
    conn.execute(
        "INSERT INTO channels (id, title, handle, thumbnail_url, url, uploads_playlist_id, description, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title, handle=excluded.handle,
           thumbnail_url=excluded.thumbnail_url, url=excluded.url,
           uploads_playlist_id=COALESCE(excluded.uploads_playlist_id, channels.uploads_playlist_id),
           description=excluded.description",
        params![
            c.id,
            c.title,
            c.handle,
            c.thumbnail_url,
            channel_url(&c.id, c.handle.as_deref()),
            c.uploads_playlist_id,
            c.description,
            now()
        ],
    )?;
    Ok(())
}

pub fn list(conn: &Connection) -> AppResult<Vec<Channel>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.title, c.handle, c.thumbnail_url, c.url, c.uploads_playlist_id, c.description, c.note,
                c.added_at, c.last_checked_at, c.exclude_from_radio,
                (SELECT COUNT(*) FROM videos v WHERE v.channel_id = c.id),
                (SELECT COUNT(*) FROM videos v LEFT JOIN watch_status w ON w.video_id = v.id
                  WHERE v.channel_id = c.id AND COALESCE(w.status,'unwatched') = 'unwatched'
                    AND v.live_status NOT IN ('live','upcoming'))
           FROM channels c ORDER BY c.title COLLATE NOCASE",
    )?;
    let mut out: Vec<Channel> = stmt
        .query_map([], |r| {
            Ok(Channel {
                id: r.get(0)?,
                title: r.get(1)?,
                handle: r.get(2)?,
                thumbnail_url: r.get(3)?,
                url: r.get(4)?,
                uploads_playlist_id: r.get(5)?,
                description: r.get(6)?,
                note: r.get(7)?,
                added_at: r.get(8)?,
                last_checked_at: r.get(9)?,
                exclude_from_radio: r.get::<_, i64>(10)? != 0,
                category_ids: vec![],
                video_count: r.get(11)?,
                unwatched_count: r.get(12)?,
                latest_video: None,
            })
        })?
        .collect::<Result<_, _>>()?;

    let mut cat = conn.prepare("SELECT category_id FROM channel_categories WHERE channel_id = ?1 ORDER BY category_id")?;
    for c in &mut out {
        c.category_ids = cat.query_map(params![c.id], |r| r.get(0))?.collect::<Result<_, _>>()?;
        c.latest_video = query_videos(
            conn,
            "WHERE v.channel_id = ?1 AND v.live_status <> 'upcoming' ORDER BY v.published_at DESC LIMIT 1",
            params![c.id],
        )?
        .pop();
    }
    Ok(out)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChannelPatch {
    pub note: Option<String>,
    pub exclude_from_radio: Option<bool>,
    pub category_ids: Option<Vec<i64>>,
}

pub fn update(conn: &mut Connection, id: &str, p: &ChannelPatch) -> AppResult<()> {
    if !is_registered(conn, id)? {
        return Err(AppError::NotFound("チャンネル".into()));
    }
    let tx = conn.transaction()?;
    if let Some(note) = &p.note {
        if note.chars().count() > 2000 {
            return Err(AppError::Validation("メモは 2000 文字以内にしてください".into()));
        }
        tx.execute("UPDATE channels SET note = ?1 WHERE id = ?2", params![note, id])?;
    }
    if let Some(ex) = p.exclude_from_radio {
        tx.execute("UPDATE channels SET exclude_from_radio = ?1 WHERE id = ?2", params![ex as i64, id])?;
    }
    if let Some(cats) = &p.category_ids {
        tx.execute("DELETE FROM channel_categories WHERE channel_id = ?1", params![id])?;
        for c in cats {
            tx.execute(
                "INSERT OR IGNORE INTO channel_categories (channel_id, category_id)
                 SELECT ?1, id FROM categories WHERE id = ?2",
                params![id, c],
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// 登録解除（利用者の操作のみ。AI からは呼べない）。動画の視聴状態は残す。
pub fn remove(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM channels WHERE id = ?1", params![id])?;
    Ok(())
}

/// 新着確認が必要なチャンネル（前回確認から interval 分以上たったもの）
pub fn due_for_check(conn: &Connection, interval_min: i64, force: bool) -> AppResult<Vec<(String, Option<String>)>> {
    let threshold = (chrono::Utc::now() - chrono::Duration::minutes(interval_min)).to_rfc3339();
    let sql = if force {
        "SELECT id, uploads_playlist_id FROM channels"
    } else {
        "SELECT id, uploads_playlist_id FROM channels WHERE last_checked_at IS NULL OR last_checked_at < ?1"
    };
    let mut stmt = conn.prepare(sql)?;
    let map = |r: &rusqlite::Row<'_>| Ok((r.get(0)?, r.get(1)?));
    let rows = if force { stmt.query_map([], map)? } else { stmt.query_map(params![threshold], map)? };
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn mark_checked(conn: &Connection, id: &str) -> AppResult<()> {
    let latest: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT id, published_at FROM videos WHERE channel_id = ?1 ORDER BY published_at DESC LIMIT 1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    conn.execute(
        "UPDATE channels SET last_checked_at = ?1, latest_video_id = ?2, latest_video_at = ?3 WHERE id = ?4",
        params![now(), latest.as_ref().map(|x| &x.0), latest.as_ref().and_then(|x| x.1.clone()), id],
    )?;
    Ok(())
}

pub fn videos_of(conn: &Connection, id: &str, limit: i64, offset: i64) -> AppResult<Vec<Video>> {
    query_videos(
        conn,
        "WHERE v.channel_id = ?1 ORDER BY v.published_at DESC LIMIT ?2 OFFSET ?3",
        params![id, limit.clamp(1, 200), offset.max(0)],
    )
}

// ── カテゴリー ───────────────────────────────────────────

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub color: Option<String>,
    pub channel_count: i64,
}

pub fn categories(conn: &Connection) -> AppResult<Vec<Category>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.name, c.color, (SELECT COUNT(*) FROM channel_categories cc WHERE cc.category_id = c.id)
           FROM categories c ORDER BY c.sort_order, c.id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Category { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, channel_count: r.get(3)? })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn clean_name(name: &str) -> AppResult<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 30 {
        return Err(AppError::Validation("カテゴリー名は 1〜30 文字で入力してください".into()));
    }
    Ok(n.to_string())
}

pub fn create_category(conn: &Connection, name: &str, color: Option<&str>) -> AppResult<i64> {
    let name = clean_name(name)?;
    let order: i64 = conn.query_row("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories", [], |r| r.get(0))?;
    conn.execute(
        "INSERT INTO categories (name, color, sort_order, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![name, color, order, now()],
    )
    .map_err(|e| match e {
        rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation => {
            AppError::Validation(format!("「{name}」は既にあります"))
        }
        other => other.into(),
    })?;
    Ok(conn.last_insert_rowid())
}

pub fn rename_category(conn: &Connection, id: i64, name: &str) -> AppResult<()> {
    let name = clean_name(name)?;
    conn.execute("UPDATE categories SET name = ?1 WHERE id = ?2", params![name, id])?;
    Ok(())
}

/// カテゴリーの削除（利用者の操作のみ）。チャンネル自体は消えない
pub fn delete_category(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM categories WHERE id = ?1", params![id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(id: &str) -> ChannelInfo {
        ChannelInfo {
            id: id.into(),
            title: format!("ch {id}"),
            handle: Some("@test".into()),
            thumbnail_url: None,
            uploads_playlist_id: Some("UUx".into()),
            description: String::new(),
            subscriber_count: None,
        }
    }

    #[test]
    fn channel_crud_with_categories() {
        let mut conn = crate::db::test_conn();
        add(&conn, &info("UC1")).unwrap();
        add(&conn, &info("UC1")).unwrap(); // 重複登録しても 1 件
        let game = create_category(&conn, "ゲーム", None).unwrap();
        let talk = create_category(&conn, "雑談", None).unwrap();
        assert!(create_category(&conn, "ゲーム", None).is_err());
        update(&mut conn, "UC1", &ChannelPatch { note: Some("メモ".into()), category_ids: Some(vec![game, talk, 999]), ..Default::default() }).unwrap();
        let list = list(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].url, "https://www.youtube.com/@test");
        assert_eq!(list[0].category_ids, vec![game, talk]);
        assert_eq!(list[0].note, "メモ");
        delete_category(&conn, game).unwrap();
        assert_eq!(super::list(&conn).unwrap()[0].category_ids, vec![talk]);
        assert_eq!(due_for_check(&conn, 30, false).unwrap().len(), 1);
        mark_checked(&conn, "UC1").unwrap();
        assert_eq!(due_for_check(&conn, 30, false).unwrap().len(), 0);
        remove(&conn, "UC1").unwrap();
        assert!(super::list(&conn).unwrap().is_empty());
    }
}
