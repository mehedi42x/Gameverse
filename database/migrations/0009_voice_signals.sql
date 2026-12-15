-- Proximity voice (audio-only, no video): WebRTC signaling mailbox +
-- presence positions. Media flows peer-to-peer (mesh, STUN only for now);
-- the server only relays SDP/ICE signals and nearby-player positions.
-- Signals are short-lived: delivered rows are deleted on GET and anything
-- older than 2 minutes is cleaned up. Presence rows go stale after ~15s
-- without a heartbeat and are cleaned up opportunistically.
CREATE TABLE voice_signals (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL DEFAULT 'main',
  from_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('offer', 'answer', 'ice')),
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_voice_signals_inbox
  ON voice_signals(to_user, game_id, room_id, created_at);
CREATE INDEX idx_voice_signals_sender
  ON voice_signals(from_user, created_at);
CREATE INDEX idx_voice_signals_created ON voice_signals(created_at);

CREATE TABLE voice_presence (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL DEFAULT 'main',
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  x REAL NOT NULL,
  y REAL NOT NULL,
  z REAL NOT NULL,
  muted INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (game_id, room_id, user_id)
);
CREATE INDEX idx_voice_presence_room
  ON voice_presence(game_id, room_id, updated_at);
