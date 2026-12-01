//! SQLite 接続とマイグレーション。
//! スキーマのバージョンは `PRAGMA user_version` で管理する。

use std::path::Path;

use rusqlite::Connection;

use crate::error::AppResult;

/// (適用後の user_version, SQL)
const MIGRATIONS: &[(i64, &str)] = &[
    (1, include_str!("migrations/0001_init.sql")),
    (2, include_str!("migrations/0002_ai_tool_messages.sql")),
    (3, include_str!("migrations/0003_library.sql")),
    (4, include_str!("migrations/0004_ai_memory.sql")),
    (5, include_str!("migrations/0005_sync.sql")),
];

pub fn open(path: &Path) -> AppResult<Connection> {
    let mut conn = Connection::open(path)?;
    configure(&conn)?;
    migrate(&mut conn)?;
    Ok(conn)
}

fn configure(conn: &Connection) -> AppResult<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    Ok(())
}

pub fn schema_version(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?)
}

fn migrate(conn: &mut Connection) -> AppResult<()> {
    let current = schema_version(conn)?;
    for (version, sql) in MIGRATIONS.iter().filter(|(v, _)| *v > current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
        log::info!("DB migrated to version {version}");
    }
    Ok(())
}

/// テスト用: 全マイグレーション適用済みのメモリ DB
#[cfg(test)]
pub fn test_conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    configure(&conn).unwrap();
    migrate(&mut conn).unwrap();
    conn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_apply_cleanly_and_are_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        configure(&conn).unwrap();
        migrate(&mut conn).unwrap();
        let v = schema_version(&conn).unwrap();
        assert_eq!(v, MIGRATIONS.last().unwrap().0);
        // 2回目は何もしない
        migrate(&mut conn).unwrap();
        assert_eq!(schema_version(&conn).unwrap(), v);
    }
}
