-- Claude Radio 初期スキーマ (user_version = 1)
-- 日時はすべて ISO 8601 (UTC) 文字列

-- ── 設定 ───────────────────────────────────────────
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,          -- JSON
  updated_at TEXT NOT NULL
);

-- ── 独自チャンネル登録 ─────────────────────────────
CREATE TABLE channels (
  id                  TEXT PRIMARY KEY,          -- UCxxxxxxxx
  title               TEXT NOT NULL,
  handle              TEXT,                      -- @handle
  thumbnail_url       TEXT,
  url                 TEXT NOT NULL,
  uploads_playlist_id TEXT,                      -- UUxxxxxxxx
  description         TEXT NOT NULL DEFAULT '',
  note                TEXT NOT NULL DEFAULT '',  -- ユーザーメモ
  latest_video_id     TEXT,
  latest_video_at     TEXT,
  added_at            TEXT NOT NULL,
  last_checked_at     TEXT,
  exclude_from_radio  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  color      TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE channel_categories (
  channel_id  TEXT    NOT NULL REFERENCES channels(id)   ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (channel_id, category_id)
);
CREATE INDEX idx_channel_categories_category ON channel_categories(category_id);

-- ── 動画メタデータ（全画面共通キャッシュ） ──────────
CREATE TABLE videos (
  id            TEXT PRIMARY KEY,
  channel_id    TEXT NOT NULL,
  channel_title TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  thumbnail_url TEXT,
  duration_sec  INTEGER,                         -- ライブ中は NULL
  published_at  TEXT,
  live_status   TEXT NOT NULL DEFAULT 'none'
                CHECK (live_status IN ('none','live','upcoming','completed')),
  is_short      INTEGER NOT NULL DEFAULT 0,
  fetched_at    TEXT NOT NULL
);
CREATE INDEX idx_videos_channel_published ON videos(channel_id, published_at DESC);

-- ── 視聴状態 ───────────────────────────────────────
CREATE TABLE watch_status (
  video_id       TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'unwatched'
                 CHECK (status IN ('unwatched','in_progress','watched')),
  position_sec   REAL NOT NULL DEFAULT 0,
  duration_sec   REAL,
  progress       REAL NOT NULL DEFAULT 0,        -- 0.0 〜 1.0
  last_played_at TEXT,
  watched_at     TEXT,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_watch_status_status ON watch_status(status, last_played_at DESC);

-- ── 再生履歴 ───────────────────────────────────────
CREATE TABLE play_history (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id         TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  played_at        TEXT NOT NULL,
  listened_sec     REAL NOT NULL DEFAULT 0,
  source           TEXT NOT NULL DEFAULT 'manual'   -- manual / radio / ai / queue
);
CREATE INDEX idx_play_history_played_at ON play_history(played_at DESC);

-- ── ライブラリ ─────────────────────────────────────
CREATE TABLE favorites (
  video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL
);

CREATE TABLE playlists (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  description         TEXT NOT NULL DEFAULT '',
  youtube_playlist_id TEXT,                        -- YouTube から保存した場合
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE TABLE playlist_items (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  video_id    TEXT    NOT NULL REFERENCES videos(id)    ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  added_at    TEXT    NOT NULL,
  PRIMARY KEY (playlist_id, video_id)
);

-- ── 再生キュー（終了後も保持） ─────────────────────
CREATE TABLE queue_items (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id  TEXT    NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  added_by  TEXT    NOT NULL DEFAULT 'user' CHECK (added_by IN ('user','auto','ai')),
  played    INTEGER NOT NULL DEFAULT 0,
  played_at TEXT,
  added_at  TEXT    NOT NULL
);
CREATE INDEX idx_queue_items_position ON queue_items(position);

-- ── ラジオ局 ───────────────────────────────────────
CREATE TABLE radio_stations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL
                 CHECK (kind IN ('all_channels','channels','category','genre','ai','custom')),
  config         TEXT NOT NULL DEFAULT '{}',      -- JSON: 対象・除外・シャッフル等
  created_at     TEXT NOT NULL,
  last_played_at TEXT
);

-- ── AI Director ────────────────────────────────────
CREATE TABLE ai_conversations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE ai_messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content         TEXT NOT NULL,                  -- JSON (content blocks)
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_ai_messages_conversation ON ai_messages(conversation_id, id);

-- ── YouTube API キャッシュ／クォータ ───────────────
CREATE TABLE api_cache (
  cache_key  TEXT PRIMARY KEY,
  response   TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_api_cache_expires ON api_cache(expires_at);

CREATE TABLE api_quota_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  quota_date TEXT    NOT NULL,                     -- 太平洋時間の日付 (YYYY-MM-DD)
  endpoint   TEXT    NOT NULL,
  units      INTEGER NOT NULL,
  at         TEXT    NOT NULL
);
CREATE INDEX idx_api_quota_log_date ON api_quota_log(quota_date);
