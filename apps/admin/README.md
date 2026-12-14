# apps/admin — Admin & Moderation (Phase 8)

## Implemented and tested
- `src/admin-service.ts` — server-side authorization on every operation
  (moderator subset vs admin-only; see the permission matrix in the file),
  report resolve/dismiss, suspend/unsuspend (revokes sessions),
  approve/reject game versions, game takedown (reuses the queue-consumers
  state machine), feature flags with validation, platform stats, audit log
  written for every mutating action, self-action and last-admin guards.
- `src/index.ts` — Worker fetch handler for `/api/admin/*` with D1 session
  verification (hashed token) and role lookup from the database, 401/403
  handling, D1 store adapter, and admin UI section descriptors with
  role-based visibility (visibility is a UX hint; the service enforces).
- Tests: `node --test apps/admin/test/*.test.ts` (in-memory fake store,
  tests only). Typecheck: `tsc -p apps/admin/tsconfig.json`.

## Pending / not done
- **Feature flags table**: migration 0001 has no `feature_flags` table.
  Flag reads fall back to defaults; flag writes error until a migration adds:
  `CREATE TABLE feature_flags (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));`
  (That migration lives outside this folder and is not yet written.)
- No rendered admin UI yet — only section descriptors for a future UI.
- Not deployed: `wrangler.toml` has a placeholder D1 id; needs Cloudflare
  resources and a real admin account seeded in D1.
- Human moderation operations (review queues, appeals, staffing) are
  operational work, not code; report auto-triage/ML filtering is not built.
- Room monitoring / storage monitoring dashboards are not built (stats cover
  users/games/plays/reports/versions-in-review only).
