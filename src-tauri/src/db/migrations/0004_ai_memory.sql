-- v0.6.0: AI ディレクターが覚えた好み（利用者が画面から確認・削除できる）
CREATE TABLE ai_memories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_play_history_video_played ON play_history(video_id, played_at);
