# GameVerse Android (Kotlin) — Phase 7 increment

Native Kotlin + Jetpack Compose shell beside the shipping Capacitor app
(`apps/android`). **This does not replace the Capacitor APK and nothing
here is deployed to production.** The applicationId carries a `.kotlin`
suffix so it installs side-by-side and can never overwrite the live app.

## What is in this increment

- Screens: Home, Discover (search + category filter), Games (installed),
  Friends (search / requests / accept / decline / remove), Profile
  (Boy/Girl character, display name, bio, GV balance), Auth
  (sign in / create account), Game details (chips, rating, Play with
  Resource-loading progress), Settings (quality, camera %, toggles).
- API client (`data/remote/GameVerseApi.kt`) against the existing
  single backend `https://gameverse-api.vid0.workers.dev`. Routes were
  read from `backend/api-worker/src/index.ts` (economy routes are
  mounted there from `backend/economy-service`): auth login/register/
  logout, `/api/me`, `/api/me/character`, `/api/me/profile`,
  `/api/me/developer`, `/api/games`, `/api/games/:id`,
  `/api/games/:id/rating`, package manifest/download-session/updates,
  install-record, player installed-games, friends + users/search,
  `/api/economy/gv-wallet` (read-only; purchases stay disabled).
  Transport is HttpURLConnection + org.json — no new dependency.
- Token storage (`data/auth/TokenStore.kt`): interface +
  AES-256-GCM with a non-exportable Android Keystore key; no plaintext
  token on disk, `allowBackup=false`, fails closed to signed-out.
- Download manager (`data/download/GameDownloadManager.kt`): interface +
  HTTP Range resume from a `.part` file, SHA-256 verification against
  the manifest `contentHash` before install, progress + cancel,
  local version tracking, install-record callback after success.
- Native package v2: `nativebridge/GvPkg.kt` header reader,
  `data/download/CloudPackageClient.kt` cloud download interfaces
  (Kotlin mirror of `native/engine/include/gv/cloud_download.hpp`),
  `PackageManifest.formatVersion` (additive, defaults to 1), JNI
  `verifyNativePackage()` + Vulkan probe (`vulkanAvailable()`, dlopen,
  GLES3 fallback). CI: `.github/workflows/android-native-apk.yml`
  (artifact only; live `apk-latest` untouched). Migration sequence:
  `docs/NATIVE_PACKAGE_MIGRATION.md`.
- Native host (`game/GameActivity.kt` landscape +
  `game/GameSurfaceView.kt` + `nativebridge/NativeRuntime.kt` JNI +
  `app/src/main/cpp/`): Vulkan renderer (instance/device/queue,
  Android surface, swapchain recreated on resize/out-of-date, depth,
  render pass, push-constant MVP pipeline, 2 frames in flight)
  drawing an MVP scene — rotating 3D triangle (perspective) + 2D
  quad (ortho) — touch drag orbits, gamepad stick/D-pad moves the
  quad, A button plays a tone. AAudio backend (dlopen, API 26+;
  honest Unavailable below) implementing `gv::audio::IAudioBackend`
  with SPSC ring + test tone. Play flow and Settings > "Open native
  host test" open it. **Package scene loading is not wired yet** —
  the overlay and Play message say the MVP scene is showing; no
  gameplay is claimed. Without a usable Vulkan device the renderer
  reports why and Kotlin draws a CPU fallback frame (no black
  screen, no fake frames). `GV_ENABLE_VULKAN=OFF` builds the honest
  unavailable stub instead.
- Lifecycle: portrait shell, `gameverse://game/<id>` deep link,
  shell work cancelled on destroy, interrupted downloads resume on
  next Play. GameActivity owns native surface/audio/render loop
  (Choreographer) and full native teardown when finishing.

## Not done / next

- Package scene loading into the Vulkan renderer (engine sources
  from repo `native/`, .gvpkg sections/assets, Boy/Girl characters,
  platform controls/HUD), server-authoritative room join, proximity
  voice, room chat. Renderer MVP simplifications to revisit then:
  host-visible vertex/index buffers (staging + device-local for real
  geometry), no textures/materials yet, SPIR-V assembled by
  `cpp/tools/build_shaders.py` (regenerate from `cpp/shaders/*.vert/
  .frag` with glslangValidator when available).
- Generated icon set + design-image parity pass (text glyphs for now),
  thumbnail image loading, screenshots on game details.
- Gradle wrapper is not vendored in this increment; open with Android
  Studio / a local Gradle 8.9+ to generate it. AGP 8.7.3, Kotlin
  2.0.21, Compose BOM 2024.12.01, compileSdk/targetSdk 35, minSdk 24.
- Verification so far is host-side only: desktop tests for the
  platform-free native headers (`cpp/tests/host_test.cpp`, CMake
  `-DGV_HOST_TESTS=ON` off-Android: Vulkan clip-space math, input
  mapping/dead-zone, audio ring, SPIR-V structure) and a stub-header
  compile of the Android C++ sources. The build VM has no JDK,
  kotlinc, Gradle, Android SDK/NDK, or device, so **nothing here is
  device-verified**: first Studio/CI build (NDK 26.1.10909125
  pinned, CMake 3.22.1, `c++_static`) and a phone run may surface
  fixes. Device checklist: Settings > Open native host test —
  triangle+quad visible and animating, drag orbits, status shows
  Vulkan device + rising frame count, Test sound audible (API 26+),
  rotate/background/foreground recovers, close and reopen works,
  Play on a downloaded game opens the host with the honest MVP
  message. Do not ship from this state.
