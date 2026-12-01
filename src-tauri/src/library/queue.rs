//! 再生キュー（アプリを終了しても残る）
//! 並び順は position（0 から連番）。再生中の項目と再生モードは settings テーブルの "queue_state" に保存する。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{now, videos_by_ids, Video};
use crate::error::{AppError, AppResult};

const STATE_KEY: &str = "queue_state";
pub const MAX_ITEMS: usize = 1000;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct QueueState {
    pub current_id: Option<i64>,
    pub shuffle: bool,
    /// off / all / one
    pub repeat: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub id: i64,
    pub added_by: String,
    pub played: bool,
    pub video: Video,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueView {
    pub items: Vec<QueueItem>,
    pub current_id: Option<i64>,
    pub shuffle: bool,
    pub repeat: String,
}

pub fn state(conn: &Connection) -> AppResult<QueueState> {
    let raw: Option<String> =
        conn.query_row("SELECT value FROM settings WHERE key = ?1", params![STATE_KEY], |r| r.get(0)).optional()?;
    let mut s: QueueState = raw.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default();
    if !matches!(s.repeat.as_str(), "off" | "all" | "one") {
        s.repeat = "off".into();
    }
    Ok(s)
}

fn save_state(conn: &Connection, s: &QueueState) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![STATE_KEY, serde_json::to_string(s)?, now()],
    )?;
    Ok(())
}

fn ordered_ids(conn: &Connection) -> AppResult<Vec<(i64, String)>> {
    let mut stmt = conn.prepare("SELECT id, video_id FROM queue_items ORDER BY position, id")?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn renumber(conn: &Connection, ids: &[i64]) -> AppResult<()> {
    let mut stmt = conn.prepare("UPDATE queue_items SET position = ?1 WHERE id = ?2")?;
    for (i, id) in ids.iter().enumerate() {
        stmt.execute(params![i as i64, id])?;
    }
    Ok(())
}

pub fn get(conn: &Connection) -> AppResult<QueueView> {
    let s = state(conn)?;
    let mut stmt = conn.prepare("SELECT id, video_id, added_by, played FROM queue_items ORDER BY position, id")?;
    let rows: Vec<(i64, String, String, bool)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? != 0)))?
        .collect::<Result<_, _>>()?;
    let ids: Vec<String> = rows.iter().map(|r| r.1.clone()).collect();
    let mut videos: std::collections::HashMap<String, Video> =
        videos_by_ids(conn, &ids)?.into_iter().map(|v| (v.id.clone(), v)).collect();
    let items: Vec<QueueItem> = rows
        .into_iter()
        .filter_map(|(id, vid, added_by, played)| {
            let video = videos.get(&vid).cloned().or_else(|| videos.remove(&vid))?;
            Some(QueueItem { id, added_by, played, video })
        })
        .collect();
    let current_id = s.current_id.filter(|c| items.iter().any(|i| i.id == *c));
    Ok(QueueView { items, current_id, shuffle: s.shuffle, repeat: s.repeat })
}

/// mode: end（最後に追加）/ next（再生中の次）/ now（次に入れてすぐ再生）
pub fn add(conn: &mut Connection, video_ids: &[String], mode: &str, added_by: &str) -> AppResult<QueueView> {
    if !matches!(added_by, "user" | "auto" | "ai") {
        return Err(AppError::Validation("追加元が正しくありません".into()));
    }
    if video_ids.is_empty() {
        return get(conn);
    }
    let tx = conn.transaction()?;
    let mut s = state(&tx)?;
    let mut order: Vec<i64> = ordered_ids(&tx)?.into_iter().map(|x| x.0).collect();
    if order.len() + video_ids.len() > MAX_ITEMS {
        return Err(AppError::Validation(format!("キューに入れられるのは {MAX_ITEMS} 件までです")));
    }
    let insert_at = match mode {
        "end" => order.len(),
        "next" | "now" => s.current_id.and_then(|c| order.iter().position(|x| *x == c)).map(|i| i + 1).unwrap_or(order.len()),
        _ => return Err(AppError::Validation("追加方法が正しくありません".into())),
    };
    let now = now();
    let mut new_ids = Vec::new();
    for vid in video_ids {
        tx.execute(
            "INSERT INTO queue_items (video_id, position, added_by, played, added_at) VALUES (?1, 0, ?2, 0, ?3)",
            params![vid, added_by, now],
        )?;
        new_ids.push(tx.last_insert_rowid());
    }
    order.splice(insert_at..insert_at, new_ids.iter().copied());
    renumber(&tx, &order)?;
    if mode == "now" || s.current_id.is_none() {
        if mode == "now" {
            if let Some(old) = s.current_id {
                tx.execute("UPDATE queue_items SET played = 1, played_at = ?1 WHERE id = ?2", params![now, old])?;
            }
        }
        s.current_id = new_ids.first().copied().or(s.current_id);
        save_state(&tx, &s)?;
    }
    tx.commit()?;
    get(conn)
}

pub fn remove(conn: &mut Connection, item_id: i64) -> AppResult<QueueView> {
    let tx = conn.transaction()?;
    let mut s = state(&tx)?;
    let order: Vec<i64> = ordered_ids(&tx)?.into_iter().map(|x| x.0).collect();
    if s.current_id == Some(item_id) {
        let i = order.iter().position(|x| *x == item_id);
        s.current_id = i.and_then(|i| order.get(i + 1).or_else(|| i.checked_sub(1).and_then(|j| order.get(j)))).copied();
        save_state(&tx, &s)?;
    }
    tx.execute("DELETE FROM queue_items WHERE id = ?1", params![item_id])?;
    let rest: Vec<i64> = order.into_iter().filter(|x| *x != item_id).collect();
    renumber(&tx, &rest)?;
    tx.commit()?;
    get(conn)
}

pub fn move_item(conn: &mut Connection, item_id: i64, to_index: usize) -> AppResult<QueueView> {
    let tx = conn.transaction()?;
    let mut order: Vec<i64> = ordered_ids(&tx)?.into_iter().map(|x| x.0).collect();
    let Some(from) = order.iter().position(|x| *x == item_id) else {
        return Err(AppError::NotFound("キューの項目".into()));
    };
    let id = order.remove(from);
    order.insert(to_index.min(order.len()), id);
    renumber(&tx, &order)?;
    tx.commit()?;
    get(conn)
}

/// 再生中の項目を変える。前に再生していた項目は再生済みにする
pub fn set_current(conn: &Connection, item_id: Option<i64>) -> AppResult<QueueState> {
    let mut s = state(conn)?;
    if let Some(old) = s.current_id.filter(|o| Some(*o) != item_id) {
        conn.execute("UPDATE queue_items SET played = 1, played_at = ?1 WHERE id = ?2", params![now(), old])?;
    }
    if let Some(id) = item_id {
        conn.execute("UPDATE queue_items SET played = 0 WHERE id = ?1", params![id])?;
    }
    s.current_id = item_id;
    save_state(conn, &s)?;
    Ok(s)
}

/// shuffle を ON にしたときは、再生中より後ろの項目を並べ替える
pub fn set_mode(conn: &mut Connection, shuffle: Option<bool>, repeat: Option<String>) -> AppResult<QueueView> {
    let tx = conn.transaction()?;
    let mut s = state(&tx)?;
    if let Some(r) = repeat {
        if !matches!(r.as_str(), "off" | "all" | "one") {
            return Err(AppError::Validation("リピートの設定が正しくありません".into()));
        }
        s.repeat = r;
    }
    if let Some(sh) = shuffle {
        if sh {
            shuffle_upcoming(&tx, s.current_id)?;
        }
        s.shuffle = sh;
    }
    save_state(&tx, &s)?;
    tx.commit()?;
    get(conn)
}

pub fn shuffle_upcoming(conn: &Connection, current: Option<i64>) -> AppResult<()> {
    let order: Vec<i64> = ordered_ids(conn)?.into_iter().map(|x| x.0).collect();
    let split = current.and_then(|c| order.iter().position(|x| *x == c)).map(|i| i + 1).unwrap_or(0);
    let (head, tail) = order.split_at(split);
    if tail.len() < 2 {
        return Ok(());
    }
    let placeholders = vec!["?"; tail.len()].join(",");
    let mut stmt = conn.prepare(&format!("SELECT id FROM queue_items WHERE id IN ({placeholders}) ORDER BY RANDOM()"))?;
    let shuffled: Vec<i64> =
        stmt.query_map(rusqlite::params_from_iter(tail.iter()), |r| r.get(0))?.collect::<Result<_, _>>()?;
    let mut all = head.to_vec();
    all.extend(shuffled);
    renumber(conn, &all)
}

/// mode: all（全部）/ played（再生済みだけ）/ upcoming（これから再生する分）
pub fn clear(conn: &mut Connection, mode: &str) -> AppResult<QueueView> {
    let tx = conn.transaction()?;
    let mut s = state(&tx)?;
    let order: Vec<i64> = ordered_ids(&tx)?.into_iter().map(|x| x.0).collect();
    let cur = s.current_id.and_then(|c| order.iter().position(|x| *x == c));
    let doomed: Vec<i64> = match (mode, cur) {
        ("all", _) => order.clone(),
        ("played", Some(i)) => order[..i].to_vec(),
        ("played", None) => {
            let mut stmt = tx.prepare("SELECT id FROM queue_items WHERE played = 1")?;
            let v: Vec<i64> = stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
            v
        }
        ("upcoming", Some(i)) => order[i + 1..].to_vec(),
        ("upcoming", None) => order.clone(),
        _ => return Err(AppError::Validation("消去方法が正しくありません".into())),
    };
    for id in &doomed {
        tx.execute("DELETE FROM queue_items WHERE id = ?1", params![id])?;
    }
    if s.current_id.is_some_and(|c| doomed.contains(&c)) {
        s.current_id = None;
        save_state(&tx, &s)?;
    }
    let rest: Vec<i64> = order.into_iter().filter(|x| !doomed.contains(x)).collect();
    renumber(&tx, &rest)?;
    tx.commit()?;
    get(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{sample, upsert_videos};

    fn setup() -> Connection {
        let mut conn = crate::db::test_conn();
        let vids: Vec<_> = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"].iter().map(|i| sample(i, "UC1")).collect();
        upsert_videos(&mut conn, &vids, true).unwrap();
        conn
    }

    fn titles(v: &QueueView) -> Vec<String> {
        v.items.iter().map(|i| i.video.id[..1].to_string()).collect()
    }

    #[test]
    fn add_next_now_remove_move() {
        let mut conn = setup();
        let v = add(&mut conn, &["aaaaaaaaaaa".into(), "bbbbbbbbbbb".into()], "end", "user").unwrap();
        assert_eq!(titles(&v), ["a", "b"]);
        assert_eq!(v.current_id, Some(v.items[0].id)); // 空のキューに入れたら先頭が再生中
        let v = add(&mut conn, &["ccccccccccc".into()], "next", "ai").unwrap();
        assert_eq!(titles(&v), ["a", "c", "b"]);
        let v = add(&mut conn, &["ddddddddddd".into()], "now", "user").unwrap();
        assert_eq!(titles(&v), ["a", "d", "c", "b"]);
        assert_eq!(v.current_id, Some(v.items[1].id));
        assert!(v.items[0].played);
        let b = v.items[3].id;
        let v = move_item(&mut conn, b, 0).unwrap();
        assert_eq!(titles(&v), ["b", "a", "d", "c"]);
        let cur = v.current_id.unwrap();
        let v = remove(&mut conn, cur).unwrap();
        assert_eq!(titles(&v), ["b", "a", "c"]);
        assert_eq!(v.items.iter().position(|i| Some(i.id) == v.current_id), Some(2)); // 次の項目が再生中に
        let v = clear(&mut conn, "played").unwrap();
        assert_eq!(titles(&v), ["c"]);
        let v = set_mode(&mut conn, Some(true), Some("all".into())).unwrap();
        assert!(v.shuffle);
        assert_eq!(v.repeat, "all");
        let v = clear(&mut conn, "all").unwrap();
        assert!(v.items.is_empty() && v.current_id.is_none());
    }

    #[test]
    fn shuffle_keeps_played_and_current() {
        let mut conn = setup();
        let ids: Vec<String> = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"].iter().map(|s| s.to_string()).collect();
        let v = add(&mut conn, &ids, "end", "user").unwrap();
        set_current(&conn, Some(v.items[1].id)).unwrap();
        let v = set_mode(&mut conn, Some(true), None).unwrap();
        assert_eq!(titles(&v)[..2], ["a", "b"]);
        let mut rest = titles(&v)[2..].to_vec();
        rest.sort();
        assert_eq!(rest, ["c", "d"]);
    }
}
