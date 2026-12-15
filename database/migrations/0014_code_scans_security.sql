-- C logic malware/abnormal scan audit + security alerts.
CREATE TABLE IF NOT EXISTS code_scans (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  developer_id TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  flags_json TEXT NOT NULL DEFAULT '[]',
  source_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_code_scans_game ON code_scans(game_id, created_at);
CREATE INDEX IF NOT EXISTS idx_code_scans_ok ON code_scans(ok, created_at);
