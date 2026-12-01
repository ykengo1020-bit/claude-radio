-- v0.7.0: 端末間の同期（Google ドライブ）
-- 端末ごとに番号が変わる表には uid（全端末共通の ID）を、上書きの新旧を比べる表には updated_at を持たせる。
-- 消したものは sync_tombstones に記録し、ほかの端末からよみがえらないようにする。

CREATE TABLE sync_tombstones (
  kind       TEXT NOT NULL,
  key        TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (kind, key)
);

ALTER TABLE channels ADD COLUMN updated_at TEXT;
ALTER TABLE categories ADD COLUMN updated_at TEXT;
ALTER TABLE playlists ADD COLUMN uid TEXT;
ALTER TABLE radio_stations ADD COLUMN uid TEXT;
ALTER TABLE radio_stations ADD COLUMN updated_at TEXT;
ALTER TABLE ai_conversations ADD COLUMN uid TEXT;
ALTER TABLE ai_messages ADD COLUMN uid TEXT;

UPDATE channels SET updated_at = added_at WHERE updated_at IS NULL;
UPDATE categories SET updated_at = created_at WHERE updated_at IS NULL;
UPDATE playlists SET uid = COALESCE(system_key, lower(hex(randomblob(16)))) WHERE uid IS NULL;
UPDATE radio_stations SET uid = lower(hex(randomblob(16))), updated_at = created_at WHERE uid IS NULL;
UPDATE ai_conversations SET uid = lower(hex(randomblob(16))) WHERE uid IS NULL;
UPDATE ai_messages SET uid = lower(hex(randomblob(16))) WHERE uid IS NULL;

CREATE UNIQUE INDEX idx_playlists_uid ON playlists(uid);
CREATE UNIQUE INDEX idx_radio_stations_uid ON radio_stations(uid);
CREATE UNIQUE INDEX idx_ai_conversations_uid ON ai_conversations(uid);
CREATE UNIQUE INDEX idx_ai_messages_uid ON ai_messages(uid);
CREATE UNIQUE INDEX idx_play_history_key ON play_history(video_id, played_at);
CREATE UNIQUE INDEX idx_ai_memories_content ON ai_memories(content);

-- ── 新しく作った行に uid・updated_at を付ける ──
CREATE TRIGGER trg_playlists_uid AFTER INSERT ON playlists WHEN NEW.uid IS NULL
BEGIN UPDATE playlists SET uid = COALESCE(NEW.system_key, lower(hex(randomblob(16)))) WHERE id = NEW.id; END;
CREATE TRIGGER trg_stations_uid AFTER INSERT ON radio_stations WHEN NEW.uid IS NULL
BEGIN UPDATE radio_stations SET uid = lower(hex(randomblob(16))), updated_at = COALESCE(NEW.updated_at, NEW.created_at) WHERE id = NEW.id; END;
CREATE TRIGGER trg_conversations_uid AFTER INSERT ON ai_conversations WHEN NEW.uid IS NULL
BEGIN UPDATE ai_conversations SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id; END;
CREATE TRIGGER trg_messages_uid AFTER INSERT ON ai_messages WHEN NEW.uid IS NULL
BEGIN UPDATE ai_messages SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id; END;
CREATE TRIGGER trg_channels_new AFTER INSERT ON channels WHEN NEW.updated_at IS NULL
BEGIN UPDATE channels SET updated_at = NEW.added_at WHERE id = NEW.id; END;
CREATE TRIGGER trg_categories_new AFTER INSERT ON categories WHEN NEW.updated_at IS NULL
BEGIN UPDATE categories SET updated_at = NEW.created_at WHERE id = NEW.id; END;

-- ── 利用者が変えたときだけ updated_at を進める（新着の確認では進めない） ──
CREATE TRIGGER trg_channels_touch AFTER UPDATE OF note, exclude_from_radio ON channels
  WHEN NEW.updated_at IS OLD.updated_at
BEGIN UPDATE channels SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;
CREATE TRIGGER trg_channel_categories_add AFTER INSERT ON channel_categories
BEGIN UPDATE channels SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.channel_id; END;
CREATE TRIGGER trg_channel_categories_del AFTER DELETE ON channel_categories
BEGIN UPDATE channels SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.channel_id; END;
CREATE TRIGGER trg_categories_touch AFTER UPDATE OF name, color ON categories
  WHEN NEW.updated_at IS OLD.updated_at
BEGIN UPDATE categories SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;
CREATE TRIGGER trg_stations_touch AFTER UPDATE OF name, kind, config ON radio_stations
  WHEN NEW.updated_at IS OLD.updated_at
BEGIN UPDATE radio_stations SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;

-- ── 消した記録 ──
CREATE TRIGGER trg_tomb_channels AFTER DELETE ON channels
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('channel', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_categories AFTER DELETE ON categories
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('category', OLD.name, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_watch AFTER DELETE ON watch_status
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('watch', OLD.video_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_history AFTER DELETE ON play_history
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('history', OLD.video_id || '|' || OLD.played_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_favorites AFTER DELETE ON favorites
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('favorite', OLD.video_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_playlists AFTER DELETE ON playlists WHEN OLD.uid IS NOT NULL
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('playlist', OLD.uid, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_playlist_items AFTER DELETE ON playlist_items
  WHEN EXISTS (SELECT 1 FROM playlists WHERE id = OLD.playlist_id AND uid IS NOT NULL)
BEGIN INSERT OR REPLACE INTO sync_tombstones
  VALUES ('playlist_item', (SELECT uid FROM playlists WHERE id = OLD.playlist_id) || '|' || OLD.video_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_stations AFTER DELETE ON radio_stations WHEN OLD.uid IS NOT NULL
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('station', OLD.uid, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_memories AFTER DELETE ON ai_memories
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('memory', OLD.content, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_conversations AFTER DELETE ON ai_conversations WHEN OLD.uid IS NOT NULL
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('conversation', OLD.uid, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
CREATE TRIGGER trg_tomb_messages AFTER DELETE ON ai_messages WHEN OLD.uid IS NOT NULL
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('message', OLD.uid, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
-- カテゴリー名を変えたら、古い名前はほかの端末でも消えるようにする
CREATE TRIGGER trg_tomb_category_rename AFTER UPDATE OF name ON categories WHEN OLD.name <> NEW.name
BEGIN INSERT OR REPLACE INTO sync_tombstones VALUES ('category', OLD.name, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
