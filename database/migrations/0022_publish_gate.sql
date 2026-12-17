-- Publishing gate: auditor verdict + admin approval before publish.
--
-- Before this migration a developer could self-publish any deployed
-- version and the source auditor was advisory only: its verdict was
-- normalised from the callback but never stored, audit jobs were not
-- bound to a game version, and admins had no review queue.
--
-- 1. audit_reports.verdict persists PASS|FAIL|INCOMPLETE from the
--    auditor callback (server-recomputed: PASS is downgraded when the
--    same payload carries critical/high findings or skipped/failed
--    tools, so a forged/optimistic verdict cannot open the gate).
-- 2. audit_jobs.version_id + version_content_hash bind a submission to
--    the exact deployed version (content_hash = SHA-256 of the stored
--    scene_json) it was submitted for. Unbound jobs stay advisory.
-- 3. publish_reviews is the admin approval queue. A developer publish
--    request for a never-published version only creates a pending row
--    (and only when a completed PASS audit is bound to that version +
--    hash); an admin approve performs the actual publish, reject
--    records a note the developer can read. Versions that were already
--    published/superseded before the gate keep republish/rollback.
--
-- Additive only. The Worker fails CLOSED for new-version publish
-- requests while this migration is missing (503, nothing published);
-- already-published games keep serving. Apply BEFORE deploying the
-- Worker build that contains the gate. No secret values are stored.

ALTER TABLE audit_reports ADD COLUMN verdict TEXT
  CHECK (verdict IS NULL OR verdict IN ('PASS', 'FAIL', 'INCOMPLETE'));

ALTER TABLE audit_jobs ADD COLUMN version_id TEXT
  REFERENCES game_versions(id) ON DELETE SET NULL;
ALTER TABLE audit_jobs ADD COLUMN version_content_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_audit_jobs_version
  ON audit_jobs(version_id, created_at DESC);

CREATE TABLE IF NOT EXISTS publish_reviews (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES game_versions(id) ON DELETE CASCADE,
  developer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  audit_job_id TEXT REFERENCES audit_jobs(id) ON DELETE SET NULL,
  version_content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  decision_note TEXT,
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_publish_reviews_one_pending
  ON publish_reviews(version_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_publish_reviews_status_requested
  ON publish_reviews(status, requested_at);
CREATE INDEX IF NOT EXISTS idx_publish_reviews_game_requested
  ON publish_reviews(game_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_publish_reviews_developer_requested
  ON publish_reviews(developer_id, requested_at DESC);
