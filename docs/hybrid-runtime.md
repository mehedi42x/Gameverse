# GameVerse Hybrid Local Game Runtime

Status: implemented in code (backend contract + Android runtime + website
rollback UI), **not yet device-tested**. See "Honest limitations" at the end
before claiming any of this works end to end on a phone.

## Idea

One Android APK contains the whole platform: account, discovery, the shared
game runtime/engine, the protected Boy/Girl characters, HUD, chat and
settings. **No game is built into the APK.** Every game is published by a
developer account on the website as a versioned *scene package*. The app
downloads the package for a game, stores it on the device, verifies it, and
executes it locally with the shared runtime.

"Hybrid" means execution is local but authority is not:

- **Local:** scene rendering, character movement/animation (platform-owned),
  physics, camera, HUD — all run on the device from the downloaded package,
  so a downloaded offline-supported game can be played with no connection.
- **Server-authoritative:** accounts, publishing, the GV/G Coin economy
  (balances, ledger, purchases), and multiplayer room state (target
  50 players/room, proximity-only voice, room text chat) live on the
  Cloudflare backend. The client never mints currency, never decides who
  owns what, and never has the final word on multiplayer state.

The website stays account/developer/publishing only — no web gameplay.

## Architecture

```
 Developer (website)                Cloudflare backend              Android app (one APK)
 -------------------                ------------------              ---------------------
 create game          ──POST──▶     API Worker (REST,
 deploy version                     session auth)
 (manifest + scene)   ──POST──▶       │  validates manifest/scene
 publish version      ──POST──▶       │  computes content hash,
 rollback version     ──POST──▶       │  package size, offline flag
                                      ▼
                                    D1 (games, versions,
                                        scene payload, users)
                                      │
 Player opens game                    │  GET /api/games/:id/package/latest
 in app               ──────────────▶ │  → manifest (version, hash,
                                      │    size, downloadUrl, ...)
                                      │  GET downloadUrl
                                      │  → package (scene JSON)
                                      ▼
                                                              ┌─────────────────────┐
                                                              │ Shared runtime      │
                                                              │ - verify hash       │
                                                              │ - store package     │
                                                              │ - run scene locally │
                                                              │ - protected Boy/Girl│
                                                              │ - HUD/chat/settings │
                                                              └─────────┬───────────┘
                                                                        │ inputs, chat,
                                                                        │ economy calls
                                      ┌──────────────────────┐          │ (server decides)
                                      │ Economy Worker       │◀─────────┤
                                      │ Room Durable Objects │◀─────────┘
                                      │ Realtime SFU (voice) │   multiplayer/voice:
                                      └──────────────────────┘   not live yet
```

Package delivery today goes through the API Worker (the scene payload is
served from D1 via the download URL in the manifest). The manifest already
carries a `downloadUrl`, so moving package bytes to R2 later is a
server-side change behind the same contract — the app does not care where
the URL points. See limitations: **R2 is not wired up yet.**

## Package manifest schema

`GET /api/games/:id/package/latest` returns:

```json
{
  "ok": true,
  "manifest": {
    "gameId": "…",
    "name": "Sky Parkour",
    "developerId": "…",
    "packageVersion": "3.0.0",
    "engineVersion": "…",
    "minimumRuntimeVersion": "…",
    "entryScene": "main",
    "assets": [],
    "permissions": [],
    "packageSize": 123456,
    "contentHash": "sha256 hex…",
    "publishedAt": "2026-12-15T…Z",
    "offlineSupported": true,
    "downloadUrl": "https://…/api/games/…/package/…"
  }
}
```

| Field | Meaning |
|---|---|
| `gameId` | Game the package belongs to. Must match the requested game. |
| `name` | Display title at publish time. |
| `developerId` | Owning developer account id. |
| `packageVersion` | Developer-chosen version string of the live version. |
| `engineVersion` | Engine version the package was built/validated against. |
| `minimumRuntimeVersion` | Oldest app runtime allowed to run this package. The app must refuse (and prompt to update) below this. |
| `entryScene` | Scene the runtime starts with. Today there is exactly one scene per package. |
| `assets` | Asset list. **Empty today** — packages are scene JSON only (see limitations). |
| `permissions` | Capability permissions the package requests. No native-code or character-system permissions exist or can be granted. |
| `packageSize` | Package size in bytes. |
| `contentHash` | SHA-256 of the package bytes. The app verifies the download against this before installing/running. |
| `publishedAt` | When this version went live (ISO timestamp). |
| `offlineSupported` | Whether the game may run without a connection once downloaded. |
| `downloadUrl` | Where to fetch the package bytes. API Worker URL today; R2-backed later, same contract. |

The developer versions endpoint (`GET /api/developer/games/:id/versions`)
also returns per-version `content_hash`, `package_size`,
`offline_supported` and `engine_version`; the website dashboard shows size
(KB), the first 12 chars of the hash, offline/online-only, and the engine
version next to each version.

## Download / install / update / rollback flow

1. **Discover.** Player taps a published game in the app. Unpublished,
   draft, superseded-only, or deleted games are not listed and their
   packages are not served.
2. **Check.** App fetches `GET /api/games/:id/package/latest` and compares
   `packageVersion` + `contentHash` with what is installed locally:
   - Nothing installed → download.
   - Same version and hash → run the local copy (works offline if
     `offlineSupported`).
   - Newer/different hash → update available; download the new package.
   - `minimumRuntimeVersion` above the app's runtime → refuse to run,
     tell the player to update the app. Never run an incompatible package.
3. **Download.** App fetches `downloadUrl`. There is **no background
   download service** yet: the download happens in-app while the player
   waits, and killing the app mid-download means starting over.
4. **Verify.** App hashes the downloaded bytes and compares with
   `contentHash`. Mismatch → discard, do not install, do not run. The
   scene JSON is also re-validated (format, spawn/platforms/checkpoints,
   protected-character rules) before first run.
5. **Install.** Verified package is written to the versioned storage layout
   below, then the `current` pointer is flipped to the new version. The
   previous version's folder is kept so a bad update can fall back locally.
6. **Run.** The shared runtime loads the entry scene from the installed
   package and runs it locally with the protected Boy/Girl character
   (platform-controlled movement/animation), clean gameplay HUD (chat
   popup top-left, settings popup top-right), landscape during gameplay.
   Economy and multiplayer calls still go to the server, which is
   authoritative; an offline session simply cannot do those.
7. **Update.** Same as install: check manifest, download, verify, write
   new version folder, flip `current`. The old version remains on disk
   until cleanup.
8. **Rollback (developer).** On the website, a superseded version gets a
   **Rollback** button (with a confirm dialog). It calls
   `POST /api/developer/games/:id/rollback {versionId}` — owner-only, and
   only published/superseded versions can be rolled back to. The rolled-back
   version becomes live, the previously live version becomes superseded,
   and players receive the change on their next update check (step 2):
   the manifest now points at the older version, whose hash differs from
   what they have, so the app downloads/verifies/installs it like any
   update. There is no push to devices and no forced downgrade mid-session.

## On-device storage layout

Primary store is the Capacitor Filesystem plugin (app-private storage):

```
games/
  <gameId>/
    current.json                  ← pointer: { "version": "3.0.0", "contentHash": "…" }
    versions/
      <version>/
        package.json              ← verified package (scene JSON today)
        manifest.json             ← manifest it was installed from
      <olderVersion>/
        package.json
        manifest.json
```

- Install writes `versions/<version>/` completely and verifies the hash
  **before** updating `current.json`, so a failed/interrupted install
  never breaks the version that was already playable.
- Rollback on the server needs no special client code: the manifest
  check sees a different version/hash and installs it as a normal update.
  If that version folder is still on disk with a matching hash, it can be
  re-pointed to without re-downloading.
- **Fallback:** where Capacitor Filesystem is unavailable (e.g. running
  the app bundle in a desktop browser for development), the same layout
  is emulated in `localStorage`. That fallback has hard size limits
  (typically ~5 MB total per origin) and is **not** suitable for real
  packages — it exists so the runtime can be exercised in a browser, not
  as a production store.

## API surface (hybrid runtime)

| Method & path | Who | Purpose |
|---|---|---|
| `POST /api/developer/games/:id/versions` | Owner/developer | Deploy a version (manifest + scene). Backend validates and computes `content_hash`, `package_size`, `offline_supported`, `engine_version`. |
| `GET /api/developer/games/:id/versions` | Owner/developer | List versions with status + package metadata above. |
| `POST /api/developer/games/:id/publish` `{versionId}` | Owner | Make a deployed version live; previous live version becomes superseded. |
| `POST /api/developer/games/:id/rollback` `{versionId}` | Owner only | Make a published/superseded version live again. Returns `{ok: true}`. |
| `GET /api/games/:id/package/latest` | Player (app) | Manifest of the live published version (schema above). 404/not-served for unpublished games. |
| `GET <downloadUrl>` | Player (app) | Package bytes (scene JSON today, served by the API Worker). |

Existing account, game-management (edit/unpublish/republish/delete) and
economy APIs are unchanged; see `docs/api-reference.md`.

## Security

- **Hash verification:** every download is SHA-256-checked against the
  manifest `contentHash` before install/run; tampered or truncated
  packages are discarded.
- **No native code:** packages are data (scene JSON). There is no way for
  a developer package to ship executable native code, and no permission
  grants it.
- **Scene-data only / script sandbox:** developer scripts are **not
  executed** in this runtime. The "sandbox" today is data-only: the
  runtime interprets validated scene data with platform code. A real
  script sandbox (Worker/iframe isolation, capability SDK) is still
  pending (Phase 3/5) and must not be claimed as done.
- **Protected Boy/Girl:** exactly two default characters, owned by the
  platform. Packages cannot replace, remove, or re-rig them, and cannot
  override movement/animation — manifest validation rejects protected
  paths/character-system tampering, and the runtime spawns the character
  itself.
- **Economy is server-only:** GV Coin / per-game G Coin balances, ledger,
  conversions and purchases are decided by the Economy Worker. A package
  (or a modified client) cannot mint currency or edit balances; offline
  play cannot spend or earn.
- **Unpublished rejection:** draft/unpublished/deleted games are not
  listed, their manifests/packages are not served, and rollback/publish
  are owner-only with status checks (rollback only to
  published/superseded versions).
- **Version gating:** `minimumRuntimeVersion` lets the platform refuse
  packages that need a newer runtime instead of crashing or mis-running.

## Phases / status

| Piece | Status |
|---|---|
| Package manifest endpoint + per-version package metadata (hash/size/offline/engine) | Implemented (backend contract) |
| Rollback endpoint (owner-only, published/superseded only) | Implemented (backend contract) |
| Website: package info per version + Rollback button with confirm | Implemented |
| Android: manifest check → download → hash verify → install → local run | Implemented in code |
| Android: Capacitor Filesystem versioned storage + `current` pointer | Implemented in code |
| Android: `localStorage` fallback store | Implemented (dev/browser only) |
| Offline play of downloaded offline-supported games | Implemented in code, not device-tested |
| R2-backed package delivery | **Not done** — API Worker serves the scene payload; `downloadUrl` abstraction is R2-ready |
| Binary assets (models/textures/audio) in packages | **Not done** — scene JSON only, `assets: []` |
| Developer scripts in a real sandbox | **Not done** — scripts are not executed |
| Server-authoritative multiplayer (50/room) + proximity voice live | **Not done** — logic exists, not live |
| Background/resumable downloads | **Not done** |
| Device testing of the full flow | **Not done** — awaiting rebuilt APK + on-device feedback |

## Honest limitations

- **No R2 yet.** Packages are delivered by the API Worker from the stored
  scene payload. This works for scene JSON but will not scale to large
  binary packages; the `downloadUrl` field is the seam where R2 will slot
  in, but that migration has not happened.
- **Package = scene JSON only.** No models, textures, audio, or script
  assets are packaged, downloaded, or loaded. `assets` in the manifest is
  currently always empty.
- **Scripts are not executed.** Anything a developer puts in a package
  beyond validated scene data does nothing. There is no script sandbox to
  escape from because there is no script execution at all yet.
- **Multiplayer and voice are not live.** Room Durable Object and
  proximity-voice logic exist and are unit-tested, but there is no live
  50-player room or WebRTC audio in the app today.
- **No background download service.** Downloads happen in the foreground
  in-app; there is no resume after the app is killed.
- **`localStorage` fallback size limits.** The browser fallback store is
  capped at a few MB total and can be evicted by the browser. It is a
  development convenience, not a supported player store.
- **Not device-tested.** This flow has not been verified on a real
  Android device. A rebuilt APK and Mehedi's on-device feedback on
  download/install/update/rollback, movement, camera, character and HUD
  are still awaited. Per project rule: not claimed complete until
  implemented **and** tested.
