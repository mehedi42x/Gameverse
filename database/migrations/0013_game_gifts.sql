-- In-game gift drops: a player near another lobby member drops one
-- inventory item in front of them. The drop is escrowed in this table
-- (sender deducts locally only after the server accepts) and only the
-- named recipient can claim it, exactly once (atomic status flip).
CREATE TABLE game_gifts (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  lobby_id TEXT NOT NULL REFERENCES game_lobbies(id) ON DELETE CASCADE,
  from_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('seed','crop','mutation')),
  crop_id TEXT NOT NULL,
  mutation TEXT CHECK (mutation IS NULL OR mutation IN ('golden','diamond')),
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  z REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'dropped'
    CHECK (status IN ('dropped','claimed','expired')),
  created_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  CHECK (from_user <> to_user),
  CHECK ((item_kind = 'mutation') = (mutation IS NOT NULL))
);
CREATE INDEX idx_game_gifts_lobby ON game_gifts(lobby_id, status, expires_at);
CREATE INDEX idx_game_gifts_to ON game_gifts(to_user, status);
CREATE INDEX idx_game_gifts_from ON game_gifts(from_user, status, created_at);
