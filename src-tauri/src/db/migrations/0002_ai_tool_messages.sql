-- AI 会話にツール実行結果（role = 'tool'）を保存できるようにする
CREATE TABLE ai_messages_new (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user','assistant','tool')),
  content         TEXT NOT NULL,                  -- JSON (ChatMessage)
  provider        TEXT,
  model           TEXT,
  created_at      TEXT NOT NULL
);
INSERT INTO ai_messages_new (id, conversation_id, role, content, created_at)
  SELECT id, conversation_id, role, content, created_at FROM ai_messages;
DROP TABLE ai_messages;
ALTER TABLE ai_messages_new RENAME TO ai_messages;
CREATE INDEX idx_ai_messages_conversation ON ai_messages(conversation_id, id);
