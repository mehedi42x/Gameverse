-- Push subscriptions (disabled by default) + farm plot-group purchases.
--
-- Push: design/storage only. No provider (FCM/APNs/WebPush) is wired;
-- the Worker answers subscription registration with 503 and stores
-- nothing until the owner configures PUSH_ENABLED="true" +
-- PUSH_PROVIDER + PUSH_API_KEY (secret) + PUSH_API_URL (see
-- backend/api-worker/src/push.ts). A device token / WebPush endpoint
-- is credential-equivalent: `token` holds the real value because a
-- future sender needs it (it cannot be one-way hashed like a
-- password), `token_hash` (SHA-256) exists only for dedupe/lookup,
-- and neither token, keys_json nor token_hash is ever returned by an
-- API or logged. Owners can list (metadata only) and delete their
-- subscriptions even while push is disabled. UNIQUE(token_hash)
-- makes re-registering the same device idempotent and lets a device
-- move to a new account by re-registering.
--
-- Farm: purchased plot groups live in farm_state.state_json as the
-- OPTIONAL unlockedGroups field (pre-existing rows parse unchanged),
-- so the only schema change is farm_ledger.action's CHECK accepting
-- 'buy_plot_group'. SQLite cannot alter a CHECK in place, so the
-- table is rebuilt exactly as in migration 0018 (idempotent:
-- re-running copies current rows into the rebuilt table again and
-- preserves them). Requires migrations 0016 + 0018 (farm_ledger must
-- exist); migrations apply in filename order.

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
  token TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  keys_json TEXT,
  device_label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
  ON push_subscriptions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS farm_ledger_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN
    ('plant', 'water', 'harvest', 'sell',
     'claim_daily_task', 'buy_decoration',
     'place_decoration', 'remove_decoration',
     'buy_plot_group')),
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
