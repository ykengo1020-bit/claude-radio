//! 端末間の同期（Google ドライブ）用のデータベース操作。
//! まとめ方（どちらが新しいか）は Web 版と共通の TypeScript（src/features/sync）で決め、
//! ここでは決まった表の読み書きだけを行う。
//! 読めるのは SELECT だけ、書けるのは同期対象の表への INSERT・UPDATE・DELETE だけに絞っている。

use rusqlite::types::{Value as SqlValue, ValueRef};
use serde::Deserialize;
use serde_json::{Map, Value};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

const WRITABLE: &[&str] = &[
    "channels",
    "categories",
    "channel_categories",
    "videos",
    "watch_status",
    "play_history",
    "favorites",
    "playlists",
    "playlist_items",
    "radio_stations",
    "ai_memories",
    "ai_conversations",
    "ai_messages",
    "sync_tombstones",
    "settings",
];

const FORBIDDEN: &[&str] = &["attach", "detach", "pragma", "vacuum", "load_extension", "create", "drop", "alter", "reindex", "sqlite_master", "sqlite_schema"];

fn words(sql: &str) -> Vec<String> {
    sql.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|w| !w.is_empty())
        .map(|w| w.to_ascii_lowercase())
        .collect()
}

fn check_common(sql: &str) -> AppResult<Vec<String>> {
    if sql.contains(';') {
        return Err(AppError::Validation("同期: 1 回に 1 つの文だけ実行できます".into()));
    }
    let w = words(sql);
    if let Some(bad) = w.iter().find(|x| FORBIDDEN.contains(&x.as_str()) || x.starts_with("pragma_") || x.starts_with("sqlite_")) {
        return Err(AppError::Validation(format!("同期: 使えない命令です（{bad}）")));
    }
    Ok(w)
}

fn check_read(sql: &str) -> AppResult<()> {
    let w = check_common(sql)?;
    if w.first().map(String::as_str) != Some("select") && w.first().map(String::as_str) != Some("with") {
        return Err(AppError::Validation("同期: 読み取りは SELECT だけです".into()));
    }
    Ok(())
}

fn check_write(sql: &str) -> AppResult<()> {
    let w = check_common(sql)?;
    let target = match w.first().map(String::as_str) {
        Some("insert") | Some("replace") => w.iter().skip_while(|x| *x != "into").nth(1),
        Some("update") => w.iter().skip(1).find(|x| !matches!(x.as_str(), "or" | "ignore" | "replace")),
        Some("delete") => w.iter().skip_while(|x| *x != "from").nth(1),
        _ => None,
    };
    match target {
        Some(t) if WRITABLE.contains(&t.as_str()) => Ok(()),
        _ => Err(AppError::Validation("同期: 書き込めない表です".into())),
    }
}

fn to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => n.as_i64().map(SqlValue::Integer).unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

fn from_sql(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => Value::Null,
    }
}

#[tauri::command]
pub fn sync_query(state: State<'_, AppState>, sql: String, params: Option<Vec<Value>>) -> AppResult<Vec<Map<String, Value>>> {
    check_read(&sql)?;
    let conn = state.db()?;
    let mut stmt = conn.prepare(&sql)?;
    let names: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let p: Vec<SqlValue> = params.unwrap_or_default().iter().map(to_sql).collect();
    let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let mut m = Map::new();
        for (i, n) in names.iter().enumerate() {
            m.insert(n.clone(), from_sql(r.get_ref(i)?));
        }
        out.push(m);
    }
    Ok(out)
}

#[derive(Deserialize)]
pub struct Statement {
    sql: String,
    #[serde(default)]
    params: Vec<Value>,
}

/// まとめて 1 つのトランザクションで実行する（途中で失敗したら全部取り消す）
#[tauri::command]
pub fn sync_execute(state: State<'_, AppState>, statements: Vec<Statement>) -> AppResult<usize> {
    for s in &statements {
        check_write(&s.sql)?;
    }
    let mut conn = state.db()?;
    let tx = conn.transaction()?;
    let mut changed = 0;
    for s in &statements {
        let p: Vec<SqlValue> = s.params.iter().map(to_sql).collect();
        changed += tx.execute(&s.sql, rusqlite::params_from_iter(p))?;
    }
    tx.commit()?;
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allows_safe_statements() {
        assert!(check_read("SELECT * FROM channels WHERE id = ?").is_ok());
        assert!(check_read("DELETE FROM channels").is_err());
        assert!(check_read("SELECT 1; DROP TABLE channels").is_err());
        assert!(check_read("SELECT * FROM pragma_table_info('x')").is_err());
        assert!(check_write("INSERT INTO favorites (video_id, added_at) VALUES (?, ?) ON CONFLICT(video_id) DO UPDATE SET added_at = excluded.added_at").is_ok());
        assert!(check_write("INSERT OR REPLACE INTO sync_tombstones VALUES (?, ?, ?)").is_ok());
        assert!(check_write("UPDATE channels SET note = ? WHERE id = ?").is_ok());
        assert!(check_write("DELETE FROM play_history WHERE video_id = ?").is_ok());
        assert!(check_write("DELETE FROM api_cache").is_err());
        assert!(check_write("INSERT INTO api_quota_log VALUES (1)").is_err());
        assert!(check_write("ATTACH DATABASE 'x' AS y").is_err());
        assert!(check_write("SELECT 1").is_err());
    }

    #[test]
    fn migration_records_tombstones_and_uids() {
        let conn = crate::db::test_conn();
        conn.execute("INSERT INTO playlists (name, created_at, updated_at) VALUES ('p', 't', 't')", []).unwrap();
        let uid: Option<String> = conn.query_row("SELECT uid FROM playlists", [], |r| r.get(0)).unwrap();
        assert_eq!(uid.as_deref().map(str::len), Some(32));
        conn.execute("DELETE FROM playlists", []).unwrap();
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM sync_tombstones WHERE kind = 'playlist'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        conn.execute("INSERT INTO channels (id, title, url, added_at) VALUES ('UC1','c','u','2026-01-01T00:00:00Z')", []).unwrap();
        conn.execute("UPDATE channels SET last_checked_at = 'x' WHERE id = 'UC1'", []).unwrap();
        let u: String = conn.query_row("SELECT updated_at FROM channels", [], |r| r.get(0)).unwrap();
        assert_eq!(u, "2026-01-01T00:00:00Z", "checking for new videos must not count as an edit");
        conn.execute("UPDATE channels SET note = 'n' WHERE id = 'UC1'", []).unwrap();
        let u: String = conn.query_row("SELECT updated_at FROM channels", [], |r| r.get(0)).unwrap();
        assert!(u.as_str() > "2026-01-01T00:00:00Z");
    }
}
