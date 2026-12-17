# Native package (.gvpkg v2) + native Android migration

Sequential migration from the shipping Capacitor/WebGL app + v1 JSON
packages to the Kotlin/NDK/Vulkan app + native binary packages.
**Backend and portal/Studio are preserved at every step**: nothing in
step 1 changes them, and later steps are additive (new optional fields,
dual-published packages) until the final cut-over gate.

## Step 1 — done in this increment (no production change)

### Native package format v2

`packages/game-package/src/native.ts` is the spec + reference
implementation; `native/engine/include/gv/gvpkg.hpp` (C++) and
`apps/android-kotlin/.../nativebridge/GvPkg.kt` (Kotlin) mirror it.

- Same `.gvpkg` extension as v1; v2 is sniffed by magic `GVPKG\0\0\0`,
  v1 readers keep rejecting it by `formatVersion` — no silent breakage.
- 64-byte header (version, flags, section count, total size, offsets),
  section table (type/offset/length/SHA-256 per section), payloads
  8-byte aligned: **manifest** JSON, **declarations** JSON (runtime
  capabilities, systems, interactions, rules, protected character-system
  declaration, logic declaration), **index** JSON
  (path/kind/mime/offset/size/SHA-256 per asset), **assets** raw bytes
  (scene JSON verbatim, thumbnail/textures/models/audio — no base64),
  optional reserved **signature** section (absent in v2.0).
- 40-byte trailer: SHA-256 of every preceding byte + `GVPKGEND`.
- Deterministic: sorted paths/keys, no timestamps — identical inputs
  give byte-identical output and the same content hash.
- Integrity: per-asset + per-section + trailer SHA-256. Authenticity
  still comes from the server-published `contentHash`/signature the
  client checks before install; a self-hash never proves origin.
- Safety rules are the v1 rules: protected character/engine paths
  rejected, unsafe/duplicate paths rejected, size/count limits,
  developer-chosen `maxPlayers` 1–50, entry scene must be present.
  Developer logic sources (e.g. `farmverse.cpp`) are *declared*, never
  embedded — native code does not ship inside a downloadable package.

### Converter (existing scene.json packages → .gvpkg v2)

```bash
node scripts/convert-gvpkg.mjs --all --out-dir /tmp/gvpkg
node scripts/convert-gvpkg.mjs --game games/farmverse --out /tmp/farmverse.gvpkg
node scripts/convert-gvpkg.mjs --verify /tmp/farmverse.gvpkg
node scripts/convert-gvpkg.mjs --inspect /tmp/farmverse.gvpkg
node --test packages/game-package/test/native-package.test.ts
```

Lossless: scene bytes and the whole legacy manifest ride along verbatim
(`manifest.legacy`); declarations are extracted views. Verified locally
2026-12-17 (converter tests 10/10, C++ reader verifies all three):

| Game | Version | .gvpkg bytes | SHA-256 (contentHash) |
|---|---|---|---|
| FarmVerse | 2.9.3 | 1,208,464 | `ff1bf4eb75cc3869291f167feb9a1ef75140ad3af31f5bae388c983ae7fcc31e` |
| Parkour Adventure | 1.2.1 | 541,696 | `f3ef8845bc13fdde09baef12996135cc3f8302f2c3114c94f3531273d1bc8b68` |
| Egg Heist | 1.0.0 | 268,664 | `69486980a76903d1fb3b48b3bf5be8b0d39d3ea59665ad4f077b8d6530d7c28c` |

Hashes change when a scene/manifest/thumbnail changes; re-run the
converter, never hand-edit a package.

### Cloud download client interfaces

- C++: `native/engine/include/gv/cloud_download.hpp` — `ITransport`
  (Range GET), `IPackageStore` (versioned dirs, atomic install, one
  rollback), `IHash` (platform SHA-256), and `CloudPackageClient`
  policy: resume only on exact Range match, fail closed without a
  hash, verify whole-file + trailer/section/asset hashes before
  install, never destroy the playable previous version.
- Kotlin: `data/download/CloudPackageClient.kt` mirrors the same
  policy/interface; `PackageManifest.formatVersion` added additively
  (absent on today's backend ⇒ defaults to 1).
- Existing backend routes are sufficient and unchanged: package
  manifest, download-session, download (Range + `x-content-sha256` /
  `x-package-version`), install-record. On-device layout:
  `games/<id>/versions/<version>/package.gvpkg` + `current.json`,
  beside today's `package.json` — v2 can never overwrite v1.

### Native Android build (alongside existing)

- `.github/workflows/android-native-apk.yml`: converter tests +
  convert/verify all three games → C++ CMake/ctest + C++ reader
  verifies each converted package → Gradle + pinned NDK 26.1.10909125
  + CMake 3.22.1 debug APK, verified to contain `libgv_runtime.so`
  per ABI, uploaded as a CI artifact only.
- It does **not** touch `android-apk.yml` or the `apk-latest` release;
  the Kotlin app keeps its `.kotlin` applicationId (side-by-side).
- Vulkan: `GV_ENABLE_VULKAN` CMake option, runtime probe via
  `dlopen("libvulkan.so")` + `vkEnumerateInstanceVersion`
  (`NativeRuntime.vulkanAvailable()`), GLES3 fallback when absent.
  libvulkan is deliberately not linked, so no-Vulkan devices still
  load the runtime. JNI also exposes `verifyNativePackage(path)`
  (structural C++ verification of a downloaded .gvpkg).
- Honest state: gameplay launch still refuses in the JNI bridge until
  the `native/` engine is linked and device-tested. This increment
  proves package format + conversion + download policy + build, not
  native gameplay.

## Step 2 — native runtime reads .gvpkg (device gate)

Link `native/engine` into `libgv_runtime`, load the verified package's
entry scene + declarations, landscape gameplay surface, protected
Boy/Girl movement/animation from the platform, Vulkan renderer with
GLES3 fallback at unchanged High/Ultra quality. Gate: Farm/Parkour/Egg
converted packages play on the owner's phone at ≥ current FPS.
Rollback: none needed — side-by-side app, live APK untouched.

## Step 3 — backend dual-publish (additive, owner-approved deploy)

- Publish pipeline also runs the converter and stores the v2 package
  under a new immutable R2 key (e.g.
  `games/<id>/versions/<version>/package.gvpkg`, D1 fallback as today);
  v1 payload and `content_hash` stay exactly as they are.
- Manifest/download-session responses gain optional `formatVersion`
  and, when the client declares `acceptedFormatVersions: [2, 1]`, the
  v2 `packageSize`/`contentHash`/`downloadUrl`. Old clients see no
  change. Studio/portal unchanged — developers publish as today.
- Gate: a native client downloads, verifies, installs and plays a
  dual-published game from production; v1 clients unaffected.
  Rollback: stop advertising v2; v1 serving never stopped.

## Step 4 — Studio publishes native-first (portal preserved)

Studio publish produces v2 directly (converter moves server-side /
into the auditor flow), v1 derived for legacy clients during the
transition. Developer declarations (capabilities, systems,
interactions, lobby size) validated against the same rules as step 1.
Gate: a newly published game installs on both clients.

## Step 5 — cut-over (explicit owner approval only)

Drop the `.kotlin` applicationId suffix, native APK becomes the
`apk-latest` release, Capacitor app retired, v1 package serving kept
for one release cycle for rollback, then removed. Real-money,
signing-key and store decisions stay separate owner gates.

## Rules that hold at every step

One backend only; no inbuilt games (every game published from a
developer account); exactly two protected Boy/Girl characters with
platform-controlled movement/animation/controls; lobby size
developer-chosen 1–50, never hardcoded; proximity voice lobby-only;
portrait shell / landscape gameplay; never lower visual quality for
speed; a new APK only for new engine capability, game content
publishes server-side; never claim a step complete before its gate
(device test where the gate says device) passes.
