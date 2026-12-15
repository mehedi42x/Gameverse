-- Multiplayer lobbies (FarmVerse v2): max 6 players per lobby, each
-- member owns one land slot (0-5). 20 online players => lobbies of
-- 6/6/6/2. Presence heartbeat (last_seen, unix ms) expires after 15s
-- and frees the slot; the Worker rebalances/merges lobbies on
-- join/leave/heartbeat so a lobby that loses players is refilled
-- from a smaller lobby (players move with their land/save).
CREATE TABLE game_lobbies (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_game_lobbies_game ON game_lobbies(game_id);

CREATE TABLE lobby_members (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  lobby_id TEXT NOT NULL REFERENCES game_lobbies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slot INTEGER NOT NULL CHECK (slot BETWEEN 0 AND 5),
  username TEXT NOT NULL DEFAULT '',
  character TEXT NOT NULL DEFAULT 'boy' CHECK (character IN ('boy', 'girl')),
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  z REAL NOT NULL DEFAULT 0,
  rot REAL NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, user_id),
  UNIQUE (game_id, lobby_id, slot)
);
CREATE INDEX idx_lobby_members_lobby ON lobby_members(game_id, lobby_id, slot);
CREATE INDEX idx_lobby_members_seen ON lobby_members(game_id, last_seen);
