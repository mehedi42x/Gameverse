-- In-app notifications + binary developer assets.
-- Additive only. The Worker degrades gracefully before this migration:
-- notification reads answer empty/0 (writes 503), asset lists answer
-- empty (uploads 503), and friend/invite/gift flows proceed without
-- creating notifications. No push provider is involved: notifications
-- are an in-app inbox only.

-- One row per recipient. Created server-side by platform events
-- (friend_request, friend_accepted, room_invite, gift_received, system);
-- clients only list their own rows and mark them read. data_json holds
-- small deep-link ids only (never invite codes or secrets).
ALTER TABLE notifications RENAME TO notifications_legacy_0017;
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN
    ('friend_request', 'friend_accepted', 'room_invite',
     'gift_received', 'system')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL DEFAULT '{}',
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO notifications (id,user_id,type,title,body,is_read,read_at,created_at)
  SELECT id,user_id,
    CASE WHEN kind IN ('friend_request','friend_accepted','room_invite','gift_received') THEN kind ELSE 'system' END,
    title,body,CASE WHEN read_at IS NULL THEN 0 ELSE 1 END,read_at,created_at
  FROM notifications_legacy_0017;
DROP TABLE notifications_legacy_0017;
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications(user_id, is_read, created_at DESC);

-- Developer binary assets (textures/models/audio). Bytes live in the R2
-- PACKAGES bucket at r2_key = assets/<game_id>/<sha256>-<basename>;
-- this table is the metadata/ownership record. Direct uploads are
-- capped at 2MB decoded by the Worker; UNIQUE(game_id, sha256, name)
-- makes re-uploading identical bytes under the same name idempotent.
ALTER TABLE game_assets RENAME TO game_assets_legacy_0017;
CREATE TABLE game_assets (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  developer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('texture', 'model', 'audio')),
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (game_id, sha256, name)
);
INSERT INTO game_assets (id,game_id,developer_id,name,kind,content_type,size_bytes,sha256,r2_key,created_at)
  SELECT a.id,a.game_id,g.developer_id,a.r2_key,
    CASE WHEN a.kind IN ('texture','model','audio') THEN a.kind ELSE 'texture' END,
    'application/octet-stream',MAX(a.size_bytes,1),'legacy-'||a.id,a.r2_key,a.created_at
  FROM game_assets_legacy_0017 a JOIN games g ON g.id=a.game_id;
DROP TABLE game_assets_legacy_0017;
CREATE INDEX IF NOT EXISTS idx_game_assets_game_created
  ON game_assets(game_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_assets_developer
  ON game_assets(developer_id, created_at DESC);
