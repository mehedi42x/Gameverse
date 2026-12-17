# Native session wiring — package / character / HUD / voice

Date: 2026-12-17. Status: **implemented locally, headless-tested,
not uploaded, not phone-tested.** This is step 2 of
`docs/NATIVE_PACKAGE_MIGRATION.md` as far as it can go without a
device: the package scene now loads and ticks in the native host,
but the Vulkan renderer still draws its MVP scene. Nothing here
claims native gameplay is visible or playable yet.

## What landed

### Package scene loading (`native/engine/include/gv/session.hpp`)

- `loadPackageScene(bytes, entrySceneHint)` accepts both formats the
  host can receive: **v2 `.gvpkg`** (entry asset by manifest hint,
  else `kind:"scene"`, else `scene.json`) and **v1 raw scene JSON**
  (what the backend serves today and the Kotlin download manager
  caches as `package.json`). Protected platform asset paths
  (`character/`, `boy.glb`, `.gvchar`, … — mirror of
  `PROTECTED_PACKAGE_PATHS`) are rejected at load even if publish
  checks were bypassed. Hash/authenticity verification stays where
  it was: download client vs server `contentHash`, `.gvpkg`
  trailer/section hashes in `cloud_download.hpp`.
- `SceneLoader` fixes found by auditing against real scenes:
  platforms declare `w/d/h` but the loader only read `sx/sy/sz`, so
  **every real platform loaded as 1×1×1**; fields are now read at
  the object's top level only (nested `logic`/`animation` can no
  longer shadow `x/y/z`), and colour/texture/`rotY`, bounds, sky/
  fog, and checkpoints are parsed.
- `CharacterController`: analog joystick magnitude is preserved
  (partial push = partial speed, full push sprints), and the
  implicit floor plane is a parameter — sessions pass a plane below
  `voidY` so falling out respawns instead of landing on an
  invisible floor at y=0 (Parkour would have caught the player).

### Protected character session (`gv::session::GameSession`)

- Exactly Boy/Girl (`parseCharacterKind` rejects anything else);
  walk 4.2 / sprint 6 / jump ~1.2 m, airborne = jump pose only,
  Run auto-run toggle (stops on Run again / joystick pull / Sit /
  Lie), Sit/Lie exclusivity, lying + joystick = crawl, camera drag
  (works airborne), zoom percent (100% = 5 m), gradual follow
  default **off**, bounds clamp, checkpoint respawn, void respawn.
- Declared surface parsed from `scene.runtime`: capabilities, HUD
  elements (bar/chip/counter/text at anchors, unknown kinds
  dropped), input-action bindings (engine controls only —
  `jump/run/sit/lie/context/joystick/camera`; anything else, e.g. a
  movement override, is dropped), multiplayer (developer-chosen
  `maxPlayers` clamped 1–50, proximity voice, interest radius).
  Fired action ids are reported per tick; executing their
  instruction lists/formulas remains the generic runtime kernel's
  job and is **not** re-implemented or faked here. HUD values
  resolve from host state (`player.*`) + kernel-supplied `vars.*`;
  unknown paths resolve to 0, never invented meaning.
- Area-streamed draw list: boxes within the quality load radius
  (Low 132 / Medium 196 / High 262 / Ultra 326 m), nearest first,
  full detail inside the radius — quality is never lowered for
  speed. This is the exact input the Vulkan scene renderer will
  consume next increment.

### Character asset (`native/engine/include/gv/gvchar.hpp`)

- `.gvchar` v1 reader + pose sampling mirroring the shipped WebGL
  rig: 52 joints, clips idle/walk/run/sit/prone/crawl, jump =
  run+idle pose blend, crossfade with hemisphere fix, CPU skinning
  bounds as headless proof/fallback. Verified against the real
  Boy/Girl assets. GPU skinning + texture upload is the renderer
  increment; the character is **not drawn yet** in the native host.

### Voice (`gv::session::VoiceSession` + Kotlin signaling)

- Policy/state in C++: lobby-only (peers naming another lobby are
  rejected wholesale; lobby switch leaves first), subscribe ≤18 m /
  unsubscribe >22 m hysteresis, volume mirrors shared-types
  `proximityVolume`, mic starts muted, join requires mic
  permission, settings disable leaves.
- Kotlin: `GameVerseApi.voicePresence/voiceNearby/voiceSignal/
  voicePollSignals/voiceLeave` against the existing backend
  `/api/voice/*` routes (backend enforces lobby-only signaling),
  `data/voice/VoiceTransport.kt` interface +
  `UnavailableVoiceTransport`. **No WebRTC stack is bundled yet**,
  so join fails closed and the HUD status line says so. Bundling
  org.webrtc (mesh, STUN only today) or an SFU client implements
  the interface without touching policy/HUD/signaling. TURN/SFU
  remains a separate platform increment.

### Kotlin host + HUD (`apps/android-kotlin`)

- `nativeLaunchGame` now actually loads the package into the
  session and **rejects the launch** when it cannot (previously it
  only recorded the request). Frame loop ticks the session from
  engine controls; gamepad A/X merge into jump/context.
- Engine HUD in `GameActivity`: floating joystick bottom-left, Run
  left, Sit bottom-right / Jump above Sit / Lie left of Sit /
  contextual action left of Jump above Lie (game-declared label,
  hidden when undeclared), all 64dp with platform icon assets;
  chat popup top-left, settings popup top-right (quality, camera %,
  follow, voice, test sound, leave — persisted via the existing
  settings store), mic (permission-first) + speaker beside chat,
  declared HUD chips/bars at their anchors, honest status line.
  Right-half surface drag orbits the camera.
- Protected Boy/Girl + control-icon assets are bundled from the
  single source tree `apps/android/www/assets` via Gradle
  `sourceSets` (no second copy to drift); CI verifies the APK
  carries `assets/boy-rigged.gvchar` + `girl-rigged.gvchar`.
- Room chat popup is honest: transport not wired in the native
  host yet, no fake send.

## Headless proof (2026-12-17, this VM)

```bash
cmake -S native -B /tmp/gv-native-build && cmake --build /tmp/gv-native-build -j
ctest --test-dir /tmp/gv-native-build        # 12/12 passed
./gv_session_tests games/farmverse/scene.json \
  games/parkour-adventure/scene.json \
  apps/android/www/assets/boy-rigged.gvchar \
  apps/android/www/assets/girl-rigged.gvchar /tmp/gvpkg/*.gvpkg
# FarmVerse: 15 platforms, 904 objects, 283 solids, draw 919/919
# Parkour: 1802 platforms, 1944 objects, 2039 solids, draw 180/3746
# Boy 9502 verts / Girl 10108 verts, 52 joints, 6 clips, all poses skin
```

Also run under ASan+UBSan (clean), and `jni_bridge.cpp` syntax-
checked against stub JNI/Android headers. The VM has no JDK/
kotlinc/Gradle/NDK/device, so **Kotlin compilation and everything
on-device remain unverified** — first CI build
(`android-native-apk.yml`, now also running the session test
against real scenes/packages/assets) and a phone run are the gate.

## Honest blockers / next increments

1. **Vulkan scene rendering**: textured boxes from the draw list +
   GPU-skinned Boy/Girl (bone buffer + webp texture decode/upload),
   GLES3 fallback, unchanged High/Ultra quality. Until then the
   MVP triangle/quad renders and status lines say so.
2. **Runtime kernel natively**: formula/instruction execution,
   entities/systems (growGrid/carryQuest compile-down), save —
   declared HUD `vars.*` stay 0 until the kernel supplies them.
3. **Multiplayer session**: room join/replication/nameplates in the
   Kotlin host (backend Room DO exists); chat transport with it.
4. **Voice media**: bundle WebRTC (or SFU) behind
   `VoiceTransport`; TURN for restrictive NATs.
5. Device gate: Farm/Parkour converted packages on the owner's
   phone at ≥ current FPS (migration step 2 gate), then backend
   dual-publish (step 3, owner-approved deploy).
