//! お気に入り・プレイリスト（YouTube から保存したもの、自分で作ったもの、「後で聴く」）

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::{now, query_videos, Video};
use crate::error::{AppError, AppResult};

pub const WATCH_LATER: &str = "watch_later";

pub fn set_favorite(conn: &Connection, video_id: &str, on: bool) -> AppResult<()> {
    if on {
        conn.execute("INSERT OR IGNORE INTO favorites (video_id, added_at) VALUES (?1, ?2)", params![video_id, now()])?;
    } else {
        conn.execute("DELETE FROM favorites WHERE video_id = ?1", params![video_id])?;
    }
    Ok(())
}

pub fn favorites(conn: &Connection) -> AppResult<Vec<Video>> {
    query_videos(conn, "WHERE f.video_id IS NOT NULL ORDER BY f.added_at DESC", [])
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub youtube_playlist_id: Option<String>,
    pub system_key: Option<String>,
    pub item_count: i64,
    pub thumbnail_url: Option<String>,
    pub updated_at: String,
}

pub fn list(conn: &Connection) -> AppResult<Vec<Playlist>> {
    ensure_watch_later(conn)?;
    let mut stmt = conn.prepare(
        "SELECT p.id, p.name, p.description, p.youtube_playlist_id, p.system_key,
                (SELECT COUNT(*) FROM playlist_items i WHERE i.playlist_id = p.id),
                (SELECT v.thumbnail_url FROM playlist_items i JOIN videos v ON v.id = i.video_id
                  WHERE i.playlist_id = p.id ORDER BY i.position LIMIT 1),
                p.updated_at
           FROM playlists p ORDER BY (p.system_key IS NULL), p.updated_at DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Playlist {
            id: r.get(0)?,
            name: r.get(1)?,
            description: r.get(2)?,
            youtube_playlist_id: r.get(3)?,
            system_key: r.get(4)?,
            item_count: r.get(5)?,
            thumbnail_url: r.get(6)?,
            updated_at: r.get(7)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn ensure_watch_later(conn: &Connection) -> AppResult<i64> {
    if let Some(id) = conn
        .query_row("SELECT id FROM playlists WHERE system_key = ?1", params![WATCH_LATER], |r| r.get(0))
        .optional()?
    {
        return Ok(id);
    }
    let now = now();
    conn.execute(
        "INSERT INTO playlists (name, description, system_key, created_at, updated_at) VALUES ('後で聴く', '', ?1, ?2, ?2)",
        params![WATCH_LATER, now],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn create(conn: &Connection, name: &str, youtube_playlist_id: Option<&str>, description: &str) -> AppResult<i64> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::Validation("プレイリスト名は 1〜100 文字で入力してください".into()));
    }
    if let Some(yid) = youtube_playlist_id {
        if let Some(id) = conn
            .query_row("SELECT id FROM playlists WHERE youtube_playlist_id = ?1", params![yid], |r| r.get(0))
            .optional()?
        {
            return Ok(id);
        }
    }
    let now = now();
    conn.execute(
        "INSERT INTO playlists (name, description, youtube_playlist_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![name, description, youtube_playlist_id, now],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn items(conn: &Connection, playlist_id: i64) -> AppResult<Vec<Video>> {
    query_videos(
        conn,
        "JOIN playlist_items i ON i.video_id = v.id WHERE i.playlist_id = ?1 ORDER BY i.position",
        params![playlist_id],
    )
}

pub fn add_videos(conn: &mut Connection, playlist_id: i64, video_ids: &[String]) -> AppResult<usize> {
    let tx = conn.transaction()?;
    let start: i64 =
        tx.query_row("SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_items WHERE playlist_id = ?1", params![playlist_id], |r| r.get(0))?;
    let now = now();
    let mut added = 0;
    for (pos, v) in (start..).zip(video_ids) {
        added += tx.execute(
            "INSERT OR IGNORE INTO playlist_items (playlist_id, video_id, position, added_at) VALUES (?1, ?2, ?3, ?4)",
            params![playlist_id, v, pos, now],
        )?;
    }
    tx.execute("UPDATE playlists SET updated_at = ?1 WHERE id = ?2", params![now, playlist_id])?;
    tx.commit()?;
    Ok(added)
}

/// 利用者の操作のみ
pub fn remove_video(conn: &Connection, playlist_id: i64, video_id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM playlist_items WHERE playlist_id = ?1 AND video_id = ?2", params![playlist_id, video_id])?;
    Ok(())
}

/// 利用者の操作のみ。「後で聴く」は削除できない
pub fn delete(conn: &Connection, playlist_id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM playlists WHERE id = ?1 AND system_key IS NULL", params![playlist_id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{sample, upsert_videos};

    #[test]
    fn favorites_and_playlists() {
        let mut conn = crate::db::test_conn();
        upsert_videos(&mut conn, &[sample("aaaaaaaaaaa", "UC1"), sample("bbbbbbbbbbb", "UC1")], true).unwrap();
        set_favorite(&conn, "aaaaaaaaaaa", true).unwrap();
        set_favorite(&conn, "aaaaaaaaaaa", true).unwrap();
        assert_eq!(favorites(&conn).unwrap().len(), 1);
        assert!(favorites(&conn).unwrap()[0].favorite);
        let wl = ensure_watch_later(&conn).unwrap();
        assert_eq!(ensure_watch_later(&conn).unwrap(), wl);
        let p = create(&conn, "作業用", Some("PLx"), "").unwrap();
        assert_eq!(create(&conn, "重複", Some("PLx"), "").unwrap(), p);
        assert_eq!(add_videos(&mut conn, p, &["bbbbbbbbbbb".into(), "aaaaaaaaaaa".into(), "bbbbbbbbbbb".into()]).unwrap(), 2);
        assert_eq!(items(&conn, p).unwrap()[0].id, "bbbbbbbbbbb");
        let l = list(&conn).unwrap();
        assert_eq!(l[0].system_key.as_deref(), Some(WATCH_LATER));
        delete(&conn, wl).unwrap();
        assert_eq!(list(&conn).unwrap().len(), 2, "watch later cannot be deleted");
    }
}
