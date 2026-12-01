//! AI ディレクターの会話の保存。
//! 会話の削除は利用者の「新しい会話」操作でのみ行い、AI のツールからは呼べない。

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::ChatMessage;
use crate::error::AppResult;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessage {
    pub id: i64,
    #[serde(flatten)]
    pub message: ChatMessage,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub created_at: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: i64,
    pub messages: Vec<StoredMessage>,
}

/// 最後に使った会話を返す。無ければ作る。
pub fn active(conn: &Connection) -> AppResult<Conversation> {
    let id: Option<i64> = conn
        .query_row("SELECT id FROM ai_conversations ORDER BY updated_at DESC, id DESC LIMIT 1", [], |r| r.get(0))
        .optional()?;
    let id = match id {
        Some(id) => id,
        None => create(conn)?,
    };
    Ok(Conversation { id, messages: messages(conn, id)? })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub id: i64,
    pub title: String,
    pub updated_at: String,
    pub message_count: i64,
}

pub fn list(conn: &Connection) -> AppResult<Vec<ConversationSummary>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.title, c.updated_at, (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id)
           FROM ai_conversations c ORDER BY c.updated_at DESC, c.id DESC LIMIT 200",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(ConversationSummary { id: r.get(0)?, title: r.get(1)?, updated_at: r.get(2)?, message_count: r.get(3)? })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn get(conn: &Connection, id: i64) -> AppResult<Conversation> {
    let exists: Option<i64> = conn.query_row("SELECT id FROM ai_conversations WHERE id = ?1", params![id], |r| r.get(0)).optional()?;
    if exists.is_none() {
        return Err(crate::error::AppError::NotFound("会話".into()));
    }
    // 開いた会話を「最近使った」にする
    conn.execute("UPDATE ai_conversations SET updated_at = ?1 WHERE id = ?2", params![Utc::now().to_rfc3339(), id])?;
    Ok(Conversation { id, messages: messages(conn, id)? })
}

pub fn rename(conn: &Connection, id: i64, title: &str) -> AppResult<()> {
    let t: String = title.trim().chars().take(60).collect();
    conn.execute("UPDATE ai_conversations SET title = ?1 WHERE id = ?2", params![t, id])?;
    Ok(())
}

/// 利用者の操作のみ
pub fn delete(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM ai_conversations WHERE id = ?1", params![id])?;
    Ok(())
}

/// 作り直し・編集用: 指定したメッセージ以降を消す（利用者の操作のみ）
pub fn truncate_from(conn: &Connection, conversation_id: i64, from_message_id: i64) -> AppResult<()> {
    conn.execute(
        "DELETE FROM ai_messages WHERE conversation_id = ?1 AND id >= ?2",
        params![conversation_id, from_message_id],
    )?;
    Ok(())
}

pub fn create(conn: &Connection) -> AppResult<i64> {
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO ai_conversations (title, created_at, updated_at) VALUES ('', ?1, ?1)",
        params![now],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn messages(conn: &Connection, conversation_id: i64) -> AppResult<Vec<StoredMessage>> {
    let mut stmt = conn.prepare(
        "SELECT id, content, provider, model, created_at FROM ai_messages WHERE conversation_id = ?1 ORDER BY id",
    )?;
    let rows = stmt.query_map(params![conversation_id], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get(2)?, r.get(3)?, r.get::<_, String>(4)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, json, provider, model, created_at) = row?;
        // 読めない行は飛ばす（古い形式など）
        if let Ok(message) = serde_json::from_str::<ChatMessage>(&json) {
            out.push(StoredMessage { id, message, provider, model, created_at });
        }
    }
    Ok(out)
}

/// 戻り値は追加したメッセージの ID
pub fn append(
    conn: &mut Connection,
    conversation_id: i64,
    items: &[ChatMessage],
    provider: Option<&str>,
    model: Option<&str>,
) -> AppResult<Vec<i64>> {
    let mut ids = Vec::new();
    let now = Utc::now().to_rfc3339();
    let tx = conn.transaction()?;
    for m in items {
        tx.execute(
            "INSERT INTO ai_messages (conversation_id, role, content, provider, model, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![conversation_id, m.role.as_str(), serde_json::to_string(m)?, provider, model, now],
        )?;
        ids.push(tx.last_insert_rowid());
    }
    // 最初の発言をタイトルにする
    if let Some(first) = items.iter().find(|m| m.role == super::Role::User) {
        let title: String = first.content.chars().take(40).collect();
        tx.execute(
            "UPDATE ai_conversations SET title = ?1 WHERE id = ?2 AND title = ''",
            params![title, conversation_id],
        )?;
    }
    tx.execute("UPDATE ai_conversations SET updated_at = ?1 WHERE id = ?2", params![now, conversation_id])?;
    tx.commit()?;
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::Role;

    fn c_id(c: &Conversation) -> i64 {
        c.id
    }

    #[test]
    fn roundtrip_with_tool_messages() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../db/migrations/0001_init.sql")).unwrap();
        conn.execute_batch(include_str!("../db/migrations/0002_ai_tool_messages.sql")).unwrap();
        let c = active(&conn).unwrap();
        let msgs = vec![
            ChatMessage { role: Role::User, content: "音量下げて".into(), tool_calls: vec![], tool_call_id: None, tool_name: None },
            ChatMessage { role: Role::Tool, content: "OK".into(), tool_calls: vec![], tool_call_id: Some("1".into()), tool_name: Some("set_volume".into()) },
        ];
        append(&mut conn, c.id, &msgs, Some("ollama"), Some("qwen3:8b")).unwrap();
        let again = active(&conn).unwrap();
        assert_eq!(again.id, c.id);
        assert_eq!(again.messages.len(), 2);
        assert_eq!(again.messages[1].message.role, Role::Tool);
        let new_id = create(&conn).unwrap();
        assert_eq!(active(&conn).unwrap().id, new_id);
        let l = list(&conn).unwrap();
        assert_eq!(l.len(), 2);
        assert_eq!(l.iter().find(|c| c.id == c_id(&again)).unwrap().title, "音量下げて");
        let ids: Vec<i64> = again.messages.iter().map(|m| m.id).collect();
        truncate_from(&conn, again.id, ids[1]).unwrap();
        assert_eq!(get(&conn, again.id).unwrap().messages.len(), 1);
        rename(&conn, again.id, "作業用の相談").unwrap();
        delete(&conn, new_id).unwrap();
        assert_eq!(list(&conn).unwrap().len(), 1);
    }
}
