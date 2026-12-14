# packages/asset-manager

Status: **Phase 4 core implemented and unit-tested locally** (7 tests).
Persistence (Android filesystem / R2) is the callers' job and is not wired
up yet; real deployment is pending Cloudflare credentials.

- `detectAssetKind` + per-kind size limits (model/texture/thumbnail/audio/
  scene/script/ui/data).
- `AssetRegistry`: SHA-256 registration with content dedupe (aliases),
  path-conflict detection, reference counting from scenes/manifests,
  missing-reference and unreferenced-asset detection.
- `extractAssetReferences`: pulls asset paths out of scene/manifest JSON.
- `planDownload`: minimal download set given required assets and cached
  hashes — drives first install, incremental updates and resume after an
  interrupted download (re-plan with whatever hashes finished).
- `LruAssetCache`: size-capped LRU eviction with pinning for the installed
  game's current version; pinned overflow is reported, never evicted.

Run: `node --test packages/asset-manager/test/*.test.ts`,
typecheck: `tsc -p packages/asset-manager/tsconfig.json`.
