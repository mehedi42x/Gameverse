-- Website backend gaps: public profiles, game reports, support tickets,
-- APK releases, password reset tokens, admin moderation.
--
-- Schema notes from earlier migrations (checked before writing this):
-- * users already has is_admin and suspended_at (0001); login already
--   rejects suspended accounts, so no new suspension column is needed.
-- * audit_logs already exists (0001) and is reused for admin actions;
--   no separate admin_audit_logs table is created.
-- * display_name/bio exist on user_profiles (0001) but NOT on users.
--   They are added to users here as the website-facing profile fields;
--   PATCH /api/me/profile keeps user_profiles in sync, and reads use
--   COALESCE(users.*, user_profiles.*) so pre-0008 profile data shows.
-- * password_resets exists (0001, token_hash PK, no id/created_at).
--   password_reset_tokens below is the table the API uses (id +
--   created_at + used_at); the old table is left untouched.
-- * sessions has no id column; token_hash is its primary key and is
--   what the sessions API exposes as the session id (a SHA-256 hash of
--   the token, never the token itself, so it cannot be replayed).

ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN bio TEXT;

-- Backfill from the existing profile table.
UPDATE users SET
  display_name = (SELECT p.display_name FROM user_profiles p WHERE p.user_id = users.id),
  bio = (SELECT p.bio FROM user_profiles p WHERE p.user_id = users.id)
WHERE EXISTS (SELECT 1 FROM user_profiles p WHERE p.user_id = users.id);

CREATE TABLE game_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN
    ('spam','inappropriate','cheating','copyright','broken','harassment','scam','other')),
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','reviewing','resolved','dismissed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_game_reports_status ON game_reports(status, created_at DESC);
CREATE INDEX idx_game_reports_game ON game_reports(game_id, created_at DESC);
CREATE INDEX idx_game_reports_user ON game_reports(user_id, created_at DESC);

CREATE TABLE support_tickets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN
    ('account','game','developer','economy','technical','other')),
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','in_progress','resolved','closed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_support_tickets_user ON support_tickets(user_id, created_at DESC);
CREATE INDEX idx_support_tickets_status ON support_tickets(status, created_at DESC);

CREATE TABLE apk_releases (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  version_code INTEGER,
  file_url TEXT NOT NULL,
  file_size INTEGER,
  release_notes TEXT,
  min_android TEXT,
  release_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (release_status IN ('draft','approved','rejected','archived')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_apk_releases_status ON apk_releases(release_status, created_at DESC);

-- Current downloadable build: the debug APK from the apk-latest GitHub
-- release. This is a testing build, not a Play Store signed release.
INSERT OR IGNORE INTO apk_releases
  (id, version, version_code, file_url, file_size, release_notes, min_android, release_status)
VALUES
  ('apk-debug-latest', 'debug-latest', NULL,
   'https://github.com/mehedi42x/Gameverse/releases/download/apk-latest/GameVerse-debug.apk',
   9962831,
   'Debug build for testing. Not Play Store signed.',
   'Android 7.0+', 'approved');

CREATE TABLE password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_password_reset_tokens_user ON password_reset_tokens(user_id, created_at DESC);
