-- Backend auditor flow: developer-submitted source audits.
--
-- A developer submits a GitHub source URL for their own game
-- (POST /api/developer/games/:id/audit/submit). The Worker stores an
-- audit_jobs row and, only when GITHUB_AUDITOR_TOKEN +
-- AUDITOR_CALLBACK_SECRET are configured as Worker secrets, dispatches
-- the audit-source.yml workflow in mehedi42x/GameVerse-Auditor. With
-- either secret missing the job stays 'queued_disabled' and nothing is
-- dispatched (honest disabled, same pattern as push/email). The
-- workflow reports back to POST /api/audit/callback (x-auditor-secret
-- header); its capped/sanitised report lands in audit_reports (one row
-- per job, upserted so callback retries are idempotent) and the job
-- status moves to running/completed/failed.
--
-- Additive only. Before this migration the Worker degrades gracefully:
-- submit/callback/job-detail answer 503, the reports list answers
-- empty with unavailable:true, and GET /api/developer/audit/status
-- still reports {enabled} from env alone. No secret values are stored
-- in either table; `error` holds only a sanitised dispatch reason.

CREATE TABLE IF NOT EXISTS audit_jobs (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  developer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('queued_disabled', 'queued', 'dispatched', 'dispatch_failed',
     'running', 'completed', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  dispatched_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_jobs_game_created
  ON audit_jobs(game_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_jobs_developer_created
  ON audit_jobs(developer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_jobs_status_created
  ON audit_jobs(status, created_at);

CREATE TABLE IF NOT EXISTS audit_reports (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES audit_jobs(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  developer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  summary TEXT NOT NULL DEFAULT '',
  findings_json TEXT NOT NULL DEFAULT '[]',
  tools_json TEXT NOT NULL DEFAULT '[]',
  report_markdown TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_reports_game_created
  ON audit_reports(game_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_reports_developer_created
  ON audit_reports(developer_id, created_at DESC);
