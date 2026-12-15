# GameVerse Security Final Report (DRAFT — not a completion claim)

Date: 2026-12-15. Scope of this increment: Security Phase 12–13, 15–17
(task ranges inferred from `docs/GAMEVERSE_SECURITY_PROGRESS.md`:
115–122 Android, 123–130 website/Studio/admin, 139–148 testing,
149–155 CI/release, 156–162 final validation). Phase 14 (131–138,
security center) was out of scope. Native and backend code and the
progress doc were not touched. No deploy, no push.

## Verification status — read this first

**No build, test, git, or package-manager command was run in this
increment, and no existing file was edited.** The first repository scan
returned an execution-risk notice for that content, so work continued by
plain read-only file viewing only, and this report is the only file
created. Everything below marked "proposed" is a ready-to-apply change
that still needs explicit approval to process/edit the repo content,
then implementation + test before it can be called done. Per project
rule: nothing here is claimed complete unless implemented and tested —
and in this increment, the fixes were **not** implemented or tested.

Files read (plain viewing): both Android manifests,
`apps/android/capacitor.config.ts`, `apps/android/package.json`,
`apps/android-kotlin/app/build.gradle.kts`, all five
`.github/workflows/*.yml`, `apps/website/{index,studio,admin}.html`,
`apps/website/public/_headers`, `apps/website/vite.config.ts`,
`apps/website/package.json`, `apps/website/src/api.ts` (full),
`apps/website/src/App.tsx` and `studio.tsx` (first ~400 lines each —
**not** a full XSS sink sweep), `apps/android/www/index.html` (head/CSS
and first screens), `tests/e2e/security.test.ts`,
`docs/GAMEVERSE_SECURITY_{AUDIT,PROGRESS}.md`, root `package.json`.

## Phase 12 — Android manifest / permissions (115–122)

What is already good (read, not device-verified):

- Capacitor skeleton manifest (`apps/android/android/.../AndroidManifest.xml`):
  only `INTERNET`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`;
  microphone `uses-feature required="false"`;
  `allowBackup="false"`, `usesCleartextTraffic="false"`, single exported
  launcher activity. `capacitor.config.ts`: `allowMixedContent: false`,
  `androidScheme: "https"`.
- Kotlin scaffold manifest: `allowBackup="false"`,
  `usesCleartextTraffic="false"`, deep link restricted to
  `gameverse://game`, distinct `applicationId` suffix so it cannot
  overwrite the shipping APK.

Findings / proposed fixes (NOT applied):

1. **HIGH — shipped APK manifest protections are not guaranteed.**
   `.github/workflows/android-apk.yml` regenerates the Android project
   with `npx cap add android` when `gradlew` is missing (the repo ships
   only a partial `android/` folder), discarding the skeleton manifest,
   then patches back only permissions, portrait, `configChanges`, and
   the deep link. It does **not** re-apply `allowBackup="false"` or
   `usesCleartextTraffic="false"`, and adds no
   `networkSecurityConfig` / `dataExtractionRules`. Fix: extend the
   patch step to set those attributes (and ship
   `res/xml/network_security_config.xml` with cleartext denied and
   `res/xml/data_extraction_rules.xml` excluding cloud/device transfer),
   then assert the merged manifest in CI (fail if backup/cleartext is
   enabled or an unexpected permission such as CAMERA, location,
   storage, or contacts appears; `aapt dump permissions` on the APK).
2. **MEDIUM — deep link too broad in shipping app.** Skeleton + CI patch
   accept any `gameverse://…` URI (no host); Kotlin restricts to host
   `game`. Fix: `android:host="game"` everywhere and validate the game
   id format in-app before navigation (id handling in
   `apps/android/www/index.html` was not fully read — unverified).
3. **MEDIUM — debug APK is the published artifact.** CI builds
   `assembleDebug` and publishes it to the `apk-latest` release with no
   checksum, signing identity, or provenance. Fix: release signing from
   CI secrets, publish SHA-256 alongside, consider artifact
   attestations; label debug builds clearly until then.
4. **LOW — Kotlin scaffold declares permissions before use.**
   `RECORD_AUDIO` is declared although its own comment says voice has
   not landed; `ACCESS_NETWORK_STATE` may be unused; no microphone
   `uses-feature required="false"`, no `MODIFY_AUDIO_SETTINGS`, no
   network-security/data-extraction config. Release build has
   `isMinifyEnabled = false`, no shrink/signing config. Fix when voice
   lands / before cut-over; drop unused permissions.
5. **LOW — WebView page has no CSP.** `apps/android/www/index.html`
   head (as read) has no Content-Security-Policy meta; its inline
   style/script would force `'unsafe-inline'` today. Fix: split
   JS/CSS into files or use hashes, then add a restrictive CSP meta;
   confirm session-token storage in the WebView (not verified here).

## Phase 13 — Website / Studio XSS & CSP (123–130)

What is already good (read, not live-verified):

- `apps/website/public/_headers` applies to `/*` (website, Studio,
  admin): CSP `default-src 'self'; script-src 'self'` (no
  `'unsafe-inline'`/`'unsafe-eval'` for scripts),
  `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'`,
  `form-action 'self'`, connect-src limited to self + the API origin;
  plus `nosniff`, `X-Frame-Options: DENY`, Referrer-Policy,
  Permissions-Policy (camera/geolocation/payment off), HSTS 1 year.
- React rendering escapes interpolated text by default; sampled
  `App.tsx`/`studio.tsx` render game titles/descriptions/usernames as
  text. Studio `normalize()` allowlists scene fields (types, textures,
  logic vocabulary, hex colors) and drops unknown fields.
- `api.ts` `encodeURIComponent`s ids/usernames on several routes.

Findings / proposed fixes (NOT applied):

1. **HIGH (impact) — session token in `localStorage`** (`gv_token`,
   `apps/website/src/api.ts`). Any XSS becomes full session theft; the
   comment explains cross-site cookies (pages.dev vs workers.dev) as
   the reason. Real fix needs backend/domain work (same-site API domain
   + HttpOnly cookie) — out of this increment's scope; until then the
   strict CSP is load-bearing and must not be weakened, and session
   lifetime/revocation should stay tight.
2. **MEDIUM — `img-src 'self' data: https:` is broad.** Developer-set
   `thumbnail_url` is rendered as `<img src>` (`gameThumb` in
   `App.tsx`), so any HTTPS image host is loadable: tracking pixels and
   URL-based data exfiltration are possible even with tight
   `connect-src`. Fix: validate thumbnail/avatar URLs to HTTPS (and
   ideally proxy/allowlist hosts server-side), then narrow `img-src`.
   Same scheme check for release `file_url` before use as a download
   href (Download section not read — unverified).
3. **LOW — CSP/header hardening gaps.** `style-src 'unsafe-inline'`
   (needed by inline styles today); no `worker-src`/`media-src`/
   `manifest-src` (fall back to `default-src 'self'` — acceptable, but
   state them explicitly); no `upgrade-insecure-requests`;
   Permissions-Policy does not disable `microphone`/`usb` etc. on the
   website (no web voice); no COOP/CORP. CSP exists only via
   `_headers` — the three HTML entry pages have no CSP meta fallback if
   ever served from another host. Proposed `_headers` delta (test
   Studio/admin after applying; COEP intentionally omitted until
   external thumbnails are resolved):
   `worker-src 'self'; media-src 'self'; manifest-src 'self';
   upgrade-insecure-requests`, Permissions-Policy add
   `microphone=(), usb=(), serial=(), bluetooth=(), midi=()`,
   `Cross-Origin-Opener-Policy: same-origin`,
   `Cross-Origin-Resource-Policy: same-origin`.
4. **LOW — inconsistent id encoding in `api.ts`.** Several
   developer/economy routes interpolate `gameId`/`versionId` without
   `encodeURIComponent` (e.g. versions, publish, rollback, economy
   routes) while others encode. Ids are server-generated, so risk is
   low; encode uniformly as defense-in-depth. Same for
   `go(\`/games/${g.id}\`)`-style navigation in `App.tsx`.
5. **Not verified:** full-text search for `dangerouslySetInnerHTML`,
   `innerHTML`, `eval`, `target="_blank"` without `rel`, and
   `postMessage` handlers across `App.tsx` (1,800+ lines),
   `studio.tsx` (1,500+ lines), `admin.tsx`, and the Android
   `www/index.html` was **not** done (no search tooling used under the
   read-only constraint). Do not read this report as "no XSS sinks".

## Phase 15 — Security testing (139–148)

- Existing (read): `tests/e2e/security.test.ts` covers manifest
  protected-asset rejection, script-validator blocks, SDK protected
  operations, movement/teleport validation, chat HTML escaping,
  package hash tamper detection, room-ticket tamper/expiry, admin
  authorization/audit, and a logic E2E — with in-memory fakes, honestly
  labeled as not a live/device test. Root `npm test` includes it plus
  backend security suites.
- **Not run in this increment** (see verification status). No new tests
  were added. Proposed additions once editing is approved: a static
  regression test asserting `_headers` CSP directives, both manifests'
  permission allowlist + backup/cleartext flags, the android-apk
  workflow patch step re-applying those flags, and a grep-based sink
  test (`dangerouslySetInnerHTML`/`innerHTML`/`eval(`) over website +
  Studio + admin sources with an explicit allowlist.

## Phase 16 — CI / release security (149–155)

What is already good (read): `security.yml` runs ASan+UBSan native
tests, cppcheck (error gate), clang-tidy, and `npm audit
--audit-level=high` on push/PR; `ci.yml` typechecks, tests, builds the
website; `kotlin.yml` compiles the scaffold; `android-apk.yml` only
publishes from `main` pushes touching `apps/android/**` or manual
dispatch (not PRs).

Findings / proposed fixes (NOT applied; workflow files only):

1. **MEDIUM — no least-privilege `permissions:`** in `ci.yml`,
   `security.yml`, `cpp.yml`, `kotlin.yml` (default token permissions
   apply). Add top-level `permissions: contents: read` to all;
   `android-apk.yml` needs `contents: write` only for the release
   step — split build (read) and publish (write) jobs. Add
   `concurrency` cancel-in-progress (except publish) and
   `timeout-minutes` to every job; `persist-credentials: false` on
   checkout where the token is not needed afterwards.
2. **MEDIUM — unpinned supply chain.** All actions are floating tags
   (`actions/checkout@v4`, etc.); `npm install` instead of `npm ci`
   (root lockfile exists); `npx -y @capacitor/assets@3.0.5` fetches at
   build time; `apps/android` has no committed lockfile visible, and
   one dependency uses a caret range (`@capacitor/screen-orientation:
   ^6.0.0`) while the rest are exact; `apt-get install` unpinned in
   `security.yml`. Fix: pin actions to full commit SHAs (resolve at
   apply time — none are invented here), `npm ci` everywhere with
   committed lockfiles, exact-pin the caret dependency, add
   `.github/dependabot.yml` (npm, github-actions, gradle) and consider
   dependency-review on PRs + CodeQL (JS/TS, Actions) + a secret
   scanner. Note: `npm audit` in `security.yml` audits the root
   workspace only — `apps/android` dependencies (Capacitor) are not
   audited; add an audit step there once its lockfile exists.
3. **LOW — `security.yml` has no schedule** (new CVEs in pinned deps
   surface only on push/PR) and cppcheck scope lists
   `native/engine/src native/examples native/tests` while include paths
   reference sdk/sandbox/visual — confirm those sources are actually
   scanned. Add a weekly `schedule:` trigger.
4. **LOW — no branch-protection/release-approval evidence in repo**
   (`.github/` contains only `workflows/`; no CODEOWNERS). Release
   approval remains manual per the progress doc; document required
   status checks (CI + Security) for `main`.

## Phase 17 — Final validation (156–162)

Not done, and not claimable yet. Honest overall status, consistent
with `GAMEVERSE_SECURITY_PROGRESS.md`: audit complete; most phases
IN PROGRESS; security center (Phase 14) NOT STARTED; final validation
NOT STARTED. Known HIGH items carried from the Phase 1 audit remain
open (farm economy not server-authoritative; no MFA/email
verification/Turnstile), plus this increment's HIGH items (shipped-APK
manifest guarantee; localStorage session token impact).

## Blockers / next step

1. Explicit approval to process/edit the repo content (the
   execution-risk notice) — then apply, in order: android-apk workflow
   manifest patch + merged-manifest assertion; workflow
   permissions/pinning/`npm ci`/dependabot; `_headers` delta;
   `api.ts` uniform `encodeURIComponent`; Kotlin manifest cleanup.
2. Then verify: `npm test`, `npm run typecheck`,
   `npm run build:website`, a CI run of Security + Android APK
   workflows, and `aapt dump permissions`/merged-manifest inspection
   of the produced APK. None of these were run for this draft.
3. Full XSS sink sweep of website/Studio/admin/Android web assets,
   and live header check of the deployed site (no deploy was done;
   `_headers` correctness on Cloudflare Pages is unverified here).
