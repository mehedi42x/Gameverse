-- Feature flags for the admin panel (Phase 8).
CREATE TABLE feature_flags (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
