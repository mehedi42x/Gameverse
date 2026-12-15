-- Farm daily tasks + decorations (server-authoritative farm extension).
--
-- Daily-task progress/claims and decoration ownership/placement live in
-- farm_state.state_json as OPTIONAL fields (daily / decorations), so no
-- new tables are needed and pre-existing state_json rows parse unchanged.
-- The only schema change: farm_ledger.action's CHECK (migration 0016)
-- must accept the new ledger actions, otherwise claim/buy/place/remove
-- inserts fail and the whole state+ledger batch rolls back.
--
-- SQLite cannot alter a CHECK in place, so the table is rebuilt.
-- Idempotent: re-running copies current rows into the rebuilt table
-- again and preserves them (INSERT OR IGNORE on the same ids/keys).
-- Requires migration 0016 (farm_ledger must exist); migrations apply
-- in filename order. Email verification / password reset need no new
-- tables: email_verifications (0001) / password_reset_tokens (0008) exist
-- and store token hashes only.

CREATE TABLE IF NOT EXISTS farm_ledger_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN
    ('plant', 'water', 'harvest', 'sell',
     'claim_daily_task', 'buy_decoration',
     'place_decoration', 'remove_decoration')),
  plot_id TEXT,
  crop_id TEXT,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  delta INTEGER NOT NULL DEFAULT 0,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  fingerprint TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, game_id, idempotency_key)
);

INSERT OR IGNORE INTO farm_ledger_new
  (id, user_id, game_id, idempotency_key, action, plot_id, crop_id,
   quantity, delta, balance_after, fingerprint, created_at)
SELECT id, user_id, game_id, idempotency_key, action, plot_id, crop_id,
       quantity, delta, balance_after, fingerprint, created_at
  FROM farm_ledger;

DROP TABLE farm_ledger;
ALTER TABLE farm_ledger_new RENAME TO farm_ledger;

CREATE INDEX IF NOT EXISTS idx_farm_ledger_user_game
  ON farm_ledger(user_id, game_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_farm_ledger_action
  ON farm_ledger(action, created_at);
