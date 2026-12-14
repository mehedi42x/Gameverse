-- GV Economy schema. All currency amounts are integers (minor units / whole coins).
-- Never use floating point for money. Ledgers are immutable: corrections are new entries.
PRAGMA foreign_keys = ON;

-- Global GV Coin wallet: one per account.
CREATE TABLE gv_wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  frozen INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE gv_coin_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('purchase','conversion_out','direct_purchase','refund','chargeback','admin_adjustment','reversal')),
  amount INTEGER NOT NULL,               -- signed delta
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  reference_type TEXT,
  reference_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_gv_ledger_user ON gv_coin_ledger(user_id, created_at);

CREATE TABLE gv_coin_packages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  gv_amount INTEGER NOT NULL CHECK (gv_amount > 0),
  bonus_amount INTEGER NOT NULL DEFAULT 0 CHECK (bonus_amount >= 0),
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),  -- e.g. cents/paisa
  currency TEXT NOT NULL,                                -- ISO 4217, admin-configured
  active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE gv_payment_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  package_id TEXT NOT NULL REFERENCES gv_coin_packages(id),
  provider TEXT NOT NULL,
  provider_order_id TEXT,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  gv_amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created','pending','paid','failed','refunded','chargeback','expired')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE INDEX idx_gv_orders_user ON gv_payment_orders(user_id, created_at);

CREATE TABLE gv_payment_events (
  id TEXT PRIMARY KEY,
  order_id TEXT REFERENCES gv_payment_orders(id),
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  signature_verified INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL DEFAULT '{}',
  processed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (provider, provider_event_id)
);

CREATE TABLE gv_refunds (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES gv_payment_orders(id),
  amount_minor INTEGER NOT NULL,
  gv_clawback INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processed','failed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE gv_chargebacks (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES gv_payment_orders(id),
  amount_minor INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Per-game G Coin economy. Developer controls the exchange rate.
CREATE TABLE game_economy_settings (
  game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
  coin_name TEXT NOT NULL DEFAULT 'G Coin',
  coin_icon_url TEXT,
  g_coin_enabled INTEGER NOT NULL DEFAULT 0,
  direct_gv_purchases_enabled INTEGER NOT NULL DEFAULT 0,
  exchange_rate INTEGER NOT NULL DEFAULT 100 CHECK (exchange_rate BETWEEN 1 AND 100000),
  min_purchase_gv INTEGER NOT NULL DEFAULT 1 CHECK (min_purchase_gv >= 1),
  max_purchase_gv INTEGER NOT NULL DEFAULT 1000 CHECK (max_purchase_gv >= min_purchase_gv),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE game_exchange_rate_history (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  developer_id TEXT NOT NULL REFERENCES users(id),
  previous_rate INTEGER,
  new_rate INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending_approval','rejected')),
  reason TEXT NOT NULL DEFAULT '',
  effective_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_rate_history_game ON game_exchange_rate_history(game_id, effective_at);

CREATE TABLE game_coin_packages (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  gv_cost INTEGER NOT NULL CHECK (gv_cost > 0),
  bonus_g INTEGER NOT NULL DEFAULT 0 CHECK (bonus_g >= 0),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_game_coin_packages ON game_coin_packages(game_id, active);

CREATE TABLE game_wallets (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, game_id)
);

CREATE TABLE game_coin_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  game_id TEXT NOT NULL REFERENCES games(id),
  kind TEXT NOT NULL CHECK (kind IN ('conversion_in','spend','earn','refund','admin_adjustment','reversal')),
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  exchange_rate INTEGER,               -- rate used, for conversions; never recalculated
  reference_type TEXT,
  reference_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_game_ledger ON game_coin_ledger(user_id, game_id, created_at);

-- Game shop: direct GV purchases and G Coin items.
CREATE TABLE game_shop_items (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  developer_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_currency TEXT NOT NULL CHECK (price_currency IN ('GV','G')),
  price_amount INTEGER NOT NULL CHECK (price_amount > 0),
  purchase_limit INTEGER,              -- per player, NULL = unlimited
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending','approved','rejected')),
  active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_shop_items_game ON game_shop_items(game_id, active);

CREATE TABLE game_purchase_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  game_id TEXT NOT NULL REFERENCES games(id),
  developer_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('g_coin_conversion','direct_gv_item','g_coin_item')),
  package_id TEXT,
  item_id TEXT,
  gv_spent INTEGER NOT NULL DEFAULT 0,
  g_received INTEGER NOT NULL DEFAULT 0,
  g_spent INTEGER NOT NULL DEFAULT 0,
  exchange_rate INTEGER,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending','completed','failed','refunded','reversed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  revenue_entry_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_purchase_orders_user ON game_purchase_orders(user_id, created_at);
CREATE INDEX idx_purchase_orders_game ON game_purchase_orders(game_id, created_at);

CREATE TABLE game_purchase_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES game_purchase_orders(id),
  event_type TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Developer revenue. 100% of eligible net proceeds initially; fees/refunds/
-- chargebacks/taxes are separate ledger lines. No silent platform commission.
CREATE TABLE developer_earnings (
  developer_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  pending_minor INTEGER NOT NULL DEFAULT 0,
  available_minor INTEGER NOT NULL DEFAULT 0,
  withdrawn_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE developer_earnings_ledger (
  id TEXT PRIMARY KEY,
  developer_id TEXT NOT NULL REFERENCES users(id),
  game_id TEXT REFERENCES games(id),
  kind TEXT NOT NULL CHECK (kind IN ('sale','processing_fee','platform_fee','tax','refund','chargeback','adjustment','payout','reversal')),
  amount_minor INTEGER NOT NULL,       -- signed delta to earnings
  gross_minor INTEGER NOT NULL DEFAULT 0,
  gv_amount INTEGER NOT NULL DEFAULT 0,
  reference_type TEXT,
  reference_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_earnings_ledger_dev ON developer_earnings_ledger(developer_id, created_at);

CREATE TABLE developer_payout_accounts (
  id TEXT PRIMARY KEY,
  developer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  account_reference TEXT NOT NULL,     -- provider-side reference, never raw bank/card data
  verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE developer_payout_requests (
  id TEXT PRIMARY KEY,
  developer_id TEXT NOT NULL REFERENCES users(id),
  payout_account_id TEXT NOT NULL REFERENCES developer_payout_accounts(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','under_review','approved','processing','paid','rejected','reversed')),
  rejection_reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT
);

CREATE TABLE developer_payout_events (
  id TEXT PRIMARY KEY,
  payout_request_id TEXT NOT NULL REFERENCES developer_payout_requests(id),
  event_type TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Security and audit.
CREATE TABLE economy_audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  actor_role TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_economy_audit ON economy_audit_logs(created_at);

CREATE TABLE economy_idempotency_keys (
  key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE economy_fraud_flags (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  game_id TEXT REFERENCES games(id),
  flag_type TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','cleared','actioned')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE economy_reconciliation_records (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  expected INTEGER NOT NULL,
  actual INTEGER NOT NULL,
  difference INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','mismatch','investigating','resolved')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
