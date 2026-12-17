# packages/game-package

Status: **Phase 4 core implemented and unit-tested locally** (12 tests).
Not yet exercised against real R2/Queue/D1 — that deployment is pending
Cloudflare credentials.

Versioned `.gvpkg` game package format (formatVersion 1): a deterministic
JSON container with per-file SHA-256 (WebCrypto), sizes and the manifest.
`buildPackage` refuses to serialize invalid contents; `parsePackage` never
throws and returns a validation report (errors/warnings) so the queue
consumer can store it on the version row.

Validation rejects: unsafe/duplicate paths, protected platform paths
(default Boy/Girl character system, engine internals — from
`PROTECTED_PACKAGE_PATHS`), disallowed extensions, oversize files/packages
(defaults: 500 files, 100 MB total, 25 MB single file), missing entry
scene or manifest assets, scripts failing the SDK `validateScript` filter,
unknown/protected SDK permissions, `maxPlayers` over the platform cap, and
engine incompatibility (`satisfiesEngineRange`, semver-ish ranges).

Also: `compareVersions` / `isNewerVersion` for update checks, and immutable
R2 keys `games/<gameId>/versions/<version>/package.gvpkg`.

Known limitation: JSON+base64 adds ~33% size overhead vs a binary archive;
accepted for an inspectable format that validates identically in Workers,
Node and the Android runtime. A binary container can be formatVersion 2.

Run: `node --test packages/game-package/test/*.test.ts`,
typecheck: `tsc -p packages/game-package/tsconfig.json`.

## Native format v2 (binary)

`src/native.ts` adds the binary `.gvpkg` formatVersion 2 (header +
section table + manifest/declarations/index/assets + SHA-256 trailer)
and `convertScenePackage()` for existing scene.json packages
(FarmVerse / Parkour Adventure / Egg Heist). v1 above is unchanged and
still what backend/portal/shipping app speak. CLI:
`node scripts/convert-gvpkg.mjs --all --out-dir /tmp/gvpkg`.
Spec, hashes and the sequential migration: `docs/NATIVE_PACKAGE_MIGRATION.md`.
Tests: `node --test packages/game-package/test/native-package.test.ts`.
