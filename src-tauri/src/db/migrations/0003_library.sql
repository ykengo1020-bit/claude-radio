-- v0.3.0: 動画詳細の取得日時、システムプレイリスト（後で聴く）、ラジオ局の並び
ALTER TABLE videos ADD COLUMN details_at TEXT;      -- videos.list で詳細を取得した日時（RSS だけなら NULL）
ALTER TABLE videos ADD COLUMN view_count INTEGER;
ALTER TABLE playlists ADD COLUMN system_key TEXT;   -- 'watch_later' など
CREATE UNIQUE INDEX idx_playlists_system_key ON playlists(system_key) WHERE system_key IS NOT NULL;
CREATE INDEX idx_play_history_video ON play_history(video_id);
CREATE INDEX idx_favorites_added ON favorites(added_at DESC);
