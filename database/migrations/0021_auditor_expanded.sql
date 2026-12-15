-- Expanded auditor (builds on 0020 audit_jobs/audit_reports, which stay
-- the submission + report records; no separate submissions table).
--
-- 1. Archive submits: POST .../audit/submit also accepts
--    {archiveBase64, archiveName} (decoded cap 10 MiB, zip/tar magic
--    validated). Bytes go to the PRIVATE R2 PACKAGES bucket under
--    audit-source/<gameId>/<jobId>/<sha256>-<name>; only the key/hash
--    metadata below is stored. There is no signed-R2-URL infra: the
--    workflow dispatch gets source_url = <api origin>/api/audit/source/
--    <jobId>?token=<expiring HMAC token> and that endpoint streams the
--    object after verifying the token + sha256. audit_jobs.source_url
--    for archive jobs stores the tokenless path only.
-- 2. Callback auth: HMAC (x-auditor-signature sha256=HMAC(timestamp.
--    rawBody) + x-auditor-timestamp, 5-minute window) when a signature
--    header is present; legacy x-auditor-secret still accepted for
--    compat. auditor_callbacks records the auth method per callback
--    and claims nonce/fingerprint so replays are idempotent no-ops
--    (same fingerprint) or 409 (nonce reused with a different body).
-- 3. Expanded rows: per-tool executions, per-finding rows and report
--    artifacts extracted from each callback (replaced wholesale per
--    callback, so retries/newer reports stay idempotent), plus
--    auditor_idempotency_keys for Idempotency-Key / x-auditor-
--    idempotency-key claims on submit + callback.
--
-- Additive only. Before this migration the Worker degrades: URL submits
-- and legacy/HMAC callbacks keep working (expanded rows/replay claims
-- are best-effort and skipped), archive submits answer 503. No secret
-- values, tokens or signatures are stored (fingerprints are hashes).
-- ALTER ... ADD COLUMN is not re-runnable; D1 migrations run once.

ALTER TABLE audit_jobs ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'url'
  CHECK (source_kind IN ('url', 'archive'));
ALTER TABLE audit_jobs ADD COLUMN source_sha256 TEXT;
ALTER TABLE audit_jobs ADD COLUMN source_r2_key TEXT;
ALTER TABLE audit_jobs ADD COLUMN source_name TEXT;
ALTER TABLE audit_jobs ADD COLUMN source_format TEXT;
ALTER TABLE audit_jobs ADD COLUMN source_size_bytes INTEGER;
CREATE INDEX IF NOT EXISTS idx_audit_jobs_source_sha256
  ON audit_jobs(source_sha256);
-- Submission/dispatch tracking: submission_id is distinct from the job
-- id (both are workflow inputs), status_detail carries the detailed
-- lifecycle status (queued/dispatching/downloading/extracting/
-- scanning/building/reporting/running/completed/failed/cancelled/
-- timed_out/incomplete) while status keeps the coarse 0020 CHECK set.
ALTER TABLE audit_jobs ADD COLUMN submission_id TEXT;
ALTER TABLE audit_jobs ADD COLUMN status_detail TEXT;
ALTER TABLE audit_jobs ADD COLUMN policy_version TEXT;
ALTER TABLE audit_jobs ADD COLUMN dispatch_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE audit_jobs ADD COLUMN dispatch_error_category TEXT;
UPDATE audit_jobs SET submission_id = id WHERE submission_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_jobs_submission_id
  ON audit_jobs(submission_id);

CREATE TABLE IF NOT EXISTS auditor_tool_executions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES audit_jobs(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN
    ('completed', 'skipped', 'failed', 'running', 'unknown')),
  exit_code INTEGER,
  version TEXT,
  reason TEXT,
  finding_count INTEGER,
  duration_ms INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (job_id, tool_name)
);
CREATE INDEX IF NOT EXISTS idx_auditor_tools_job_status
  ON auditor_tool_executions(job_id, status);

CREATE TABLE IF NOT EXISTS auditor_findings (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES audit_jobs(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT 'unknown',
  rule_id TEXT,
  severity TEXT NOT NULL DEFAULT 'unknown' CHECK (severity IN
    ('critical', 'high', 'medium', 'low', 'info', 'unknown')),
  category TEXT,
  title TEXT NOT NULL DEFAULT '',
  file_path TEXT,
  start_line INTEGER,
  end_line INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (job_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_auditor_findings_job_severity
  ON auditor_findings(job_id, severity);
CREATE INDEX IF NOT EXISTS idx_auditor_findings_tool_rule
  ON auditor_findings(tool, rule_id);

CREATE TABLE IF NOT EXISTS auditor_callbacks (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES audit_jobs(id) ON DELETE CASCADE,
  auth_method TEXT NOT NULL CHECK (auth_method IN ('hmac', 'legacy')),
  nonce TEXT UNIQUE,
  fingerprint TEXT NOT NULL UNIQUE,
  timestamp_ms INTEGER,
  status TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_auditor_callbacks_job_received
  ON auditor_callbacks(job_id, received_at DESC);

CREATE TABLE IF NOT EXISTS auditor_artifacts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES audit_jobs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT,
  url TEXT,
  sha256 TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (job_id, name, sha256)
);
CREATE INDEX IF NOT EXISTS idx_auditor_artifacts_job
  ON auditor_artifacts(job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS auditor_idempotency_keys (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  job_id TEXT REFERENCES audit_jobs(id) ON DELETE CASCADE,
  request_fingerprint TEXT NOT NULL DEFAULT '',
  response_status INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,
  UNIQUE (scope, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_auditor_idempotency_job
  ON auditor_idempotency_keys(job_id);
