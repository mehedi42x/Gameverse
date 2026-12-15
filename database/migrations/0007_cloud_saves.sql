-- Cloud saves for the hybrid local runtime: per-player, per-game progress
-- (checkpoint/time/falls). Optimistic concurrency via `version`: the app
-- sends baseVersion and gets 409 if another device saved meanwhile.
-- Economy balances are NEVER stored here; they stay server-authoritative
-- in the economy ledger tables.
CREATE TABLE player_game_saves (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  save_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, game_id)
);
CREATE INDEX idx_player_game_saves_user ON player_game_saves(user_id, updated_at DESC);
