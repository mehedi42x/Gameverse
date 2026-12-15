-- Friends + private rooms. Private lobbies are never filled by
-- public matchmaking and never merged/rebalanced; joining one
-- requires being the owner, holding an accepted room invite, or
-- presenting the invite code.
CREATE TABLE friend_links (
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','blocked')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (requester_id, addressee_id),
  CHECK (requester_id <> addressee_id)
);
CREATE INDEX idx_friend_links_addressee ON friend_links(addressee_id, status);
CREATE INDEX idx_friend_links_requester ON friend_links(requester_id, status);

ALTER TABLE game_lobbies ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE game_lobbies ADD COLUMN owner_id TEXT REFERENCES users(id);
ALTER TABLE game_lobbies ADD COLUMN invite_code TEXT;
CREATE UNIQUE INDEX idx_game_lobbies_code
  ON game_lobbies(invite_code) WHERE invite_code IS NOT NULL;

CREATE TABLE room_invites (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  lobby_id TEXT NOT NULL REFERENCES game_lobbies(id) ON DELETE CASCADE,
  from_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','declined')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_room_invites_to ON room_invites(to_user, status);
CREATE INDEX idx_room_invites_lobby ON room_invites(lobby_id, to_user);
