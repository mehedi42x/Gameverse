# backend/upload-service

Status: **Phase 4 core implemented and unit-tested locally** (6 tests,
in-memory fakes for the injected interfaces — fakes exist only in `test/`).
**Not deployed**: real D1/R2/Queue bindings are pending Cloudflare
credentials; `wrangler.toml` contains `REPLACE_WITH_...` placeholders.

Cloudflare Worker: `POST /api/games/:gameId/uploads`
`{ manifest, packageBase64, packageSha256? }` and `GET /api/uploads/:versionId`.
Auth is real: the session token (Bearer or `gv_session` cookie) is verified
against the D1 `sessions` table exactly like `backend/api-worker` (only the
token's SHA-256 hash is stored). Identity comes from the session; manifest
`developerId`/`gameId` must match it and the game's `developer_id`.
On success the package is stored at the immutable R2 key
`games/<gameId>/versions/<version>/package.gvpkg`, a `game_versions` row is
created in `processing`, and a `validate-package` job is enqueued for
`backend/queue-consumers`. Duplicate version numbers and existing package
objects are rejected (409) — versions are immutable, updates are new
version numbers. The published version is never touched by an upload.

Pending: resumable multipart upload directly to R2 via presigned URLs
(package bytes currently travel base64 in the request body, so practical
size is bounded by Worker request limits); rate limiting; Turnstile.

Run: `node --test backend/upload-service/test/*.test.ts`,
typecheck: `tsc -p backend/upload-service/tsconfig.json`.
