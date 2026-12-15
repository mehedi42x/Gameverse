-- MFA (TOTP) + server-authoritative farm state.
-- Additive only. The Worker degrades gracefully before this migration:
-- login proceeds without an MFA check (no mfa_secrets table = no enrolled
-- users can exist), the /api/auth/mfa/* endpoints answer 503, and the
-- existing client cloud-save farm flow is untouched.

-- One TOTP enrollment per user. `enabled` flips to 1 only after the user
-- proves possession with a valid code (POST /api/auth/mfa/verify); a
-- pending (enabled = 0) row never affects login.
-- NOTE: secret_base32 is necessarily recoverable server-side (TOTP verify
-- needs the shared secret; it cannot be one-way hashed like a password).
-- Protect it with DB access control; envelope encryption with a Worker
-- secret is a future hardening step. Recovery codes are stored only as
-- SHA-256 hashes (JSON array), consumed codes are removed from the array.
-- last_used_counter is the highest accepted TOTP step (replay guard).
CREATE TABLE IF NOT EXISTS mfa_secrets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_base32 TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  recovery_code_hashes_json TEXT NOT NULL DEFAULT '[]',
  last_used_counter INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  verified_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mfa_secrets_enabled
  ON mfa_secrets(enabled);

-- Server-authoritative farm state, one row per (user, game). state_json
-- is the FarmState from backend/api-worker/src/farm-authority.ts (plots,
-- inventory, processed idempotency keys); balance/level are denormalised
-- for checks and queries and must match state_json. `version` is an
-- optimistic-concurrency counter for the load -> apply -> persist cycle.
-- Nothing writes here yet: the pure state machine lands first, endpoint
-- wiring is a follow-up, and player_game_saves keeps serving the client.
CREATE TABLE IF NOT EXISTS farm_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1 AND level <= 99),
  state_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, game_id)
);
CREATE INDEX IF NOT EXISTS idx_farm_state_game
  ON farm_state(game_id, updated_at DESC);

-- Append-only farm action ledger. UNIQUE(user_id, game_id,
-- idempotency_key) is the cross-isolate anti-dupe backstop: a retried
-- plant/harvest/sell can never be recorded (or paid) twice.
-- fingerprint binds the key to the exact action payload.
CREATE TABLE IF NOT EXISTS farm_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('plant', 'water', 'harvest', 'sell')),
  plot_id TEXT,
  crop_id TEXT,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  delta INTEGER NOT NULL DEFAULT 0,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  fingerprint TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, game_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_farm_ledger_user_game
  ON farm_ledger(user_id, game_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_farm_ledger_action
  ON farm_ledger(action, created_at);
