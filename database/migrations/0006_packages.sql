-- Hybrid local game runtime: downloadable game packages.
-- A published version's scene payload can be downloaded by the Android app,
-- verified against content_hash (SHA-256 of the exact scene_json bytes),
-- cached locally and played offline. Multiplayer/economy stay server-side.
-- Existing rows get NULL content_hash/package_size; the API backfills them
-- from scene_json on first manifest/download request (ensurePackageMeta).
ALTER TABLE game_versions ADD COLUMN content_hash TEXT;
ALTER TABLE game_versions ADD COLUMN package_size INTEGER;
ALTER TABLE game_versions ADD COLUMN engine_version TEXT NOT NULL DEFAULT '1.0.0';
ALTER TABLE game_versions ADD COLUMN min_runtime_version TEXT NOT NULL DEFAULT '1.0.0';
ALTER TABLE game_versions ADD COLUMN offline_supported INTEGER NOT NULL DEFAULT 1;
ALTER TABLE game_versions ADD COLUMN release_notes TEXT;

-- One row per authenticated download attempt (audit / rate-limit hook).
CREATE TABLE game_download_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES game_versions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created','completed','failed','cancelled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT
);
CREATE INDEX idx_download_sessions_user ON game_download_sessions(user_id, created_at DESC);
CREATE INDEX idx_download_sessions_game ON game_download_sessions(game_id, created_at DESC);

-- What each player has installed locally (reported by the app after a
-- verified download); drives the installed-games list and update checks.
CREATE TABLE player_installed_games (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  package_size INTEGER,
  installed_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_played_at TEXT,
  PRIMARY KEY (user_id, game_id)
);
CREATE INDEX idx_installed_games_user ON player_installed_games(user_id, last_played_at DESC);

-- Package validation / lifecycle log (deploy validation, rollback, ...).
CREATE TABLE package_validation_logs (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  version_id TEXT REFERENCES game_versions(id) ON DELETE SET NULL,
  result TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_package_logs_game ON package_validation_logs(game_id, created_at DESC);

CREATE INDEX idx_game_versions_game_status ON game_versions(game_id, status);
