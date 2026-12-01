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

pub fn append(
    conn: &mut Connection,
    conversation_id: i64,
    items: &[ChatMessage],
    provider: Option<&str>,
    model: Option<&str>,
) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    let tx = conn.transaction()?;
    for m in items {
        tx.execute(
            "INSERT INTO ai_messages (conversation_id, role, content, provider, model, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![conversation_id, m.role.as_str(), serde_json::to_string(m)?, provider, model, now],
        )?;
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::Role;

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
    }
}
