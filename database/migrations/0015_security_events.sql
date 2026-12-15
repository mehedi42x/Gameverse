-- Security Phase 8-11 + 14: security events / risk + economy idempotency
-- payload fingerprint. Additive only; the Worker degrades gracefully
-- (empty event list / unknown risk signals) before this migration runs.
CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN
    ('auth','csrf','package','code_scan','multiplayer','economy','admin','rate_limit','other')),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN
    ('info','low','medium','high','critical')),
  action TEXT NOT NULL,
  actor_id TEXT,
  target_type TEXT,
  target_id TEXT,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_security_events_created
  ON security_events(created_at);
CREATE INDEX IF NOT EXISTS idx_security_events_severity
  ON security_events(severity, created_at);
CREATE INDEX IF NOT EXISTS idx_security_events_category
  ON security_events(category, created_at);
CREATE INDEX IF NOT EXISTS idx_security_events_actor
  ON security_events(actor_id, created_at);

-- Bind an idempotency key to actor+operation+payload fingerprint
-- (see idempotencyFingerprint in backend/api-worker/src/security-hardening.ts).
-- Nullable: legacy rows replay on actor+operation as before.
ALTER TABLE economy_idempotency_keys ADD COLUMN fingerprint TEXT;
