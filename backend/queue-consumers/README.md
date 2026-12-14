# backend/queue-consumers

Status: **Phase 4 core implemented and unit-tested locally** (10 tests,
in-memory fakes in `test/` only). **Not deployed**: real D1/R2/Queue
bindings are pending Cloudflare credentials; `wrangler.toml` contains
`REPLACE_WITH_...` placeholders (including the dead-letter queue).

Queue handler for `validate-package` jobs from `backend/upload-service`:
loads package bytes from R2, runs full `parsePackage` validation, and moves
the version `processing -> in_review` or `processing -> rejected` with the
validation report stored on the row. The D1 update is guarded by
`status = 'processing'`, so duplicate deliveries are no-ops and a published
version can never be overwritten by validation. A missing package object is
retryable (upload/queue race); a validation failure is final (acked).

Publish/rollback/takedown are pure functions (`transitionVersion`,
`publishVersion`, `takedownGame`): draft -> processing -> in_review ->
published, published -> superseded when a newer version goes live, rollback
republishes a superseded version, takedown sets the game `taken_down` and
supersedes the live version. Invalid transitions throw
`InvalidTransitionError`. Wiring these to admin/developer API endpoints and
`game_publications` audit rows is Phase 8 (admin) work.

Run: `node --test backend/queue-consumers/test/*.test.ts`,
typecheck: `tsc -p backend/queue-consumers/tsconfig.json`.
