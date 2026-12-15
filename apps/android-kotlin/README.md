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
- JNI bridge stub (`nativebridge/NativeRuntime.kt` +
  `app/src/main/cpp/jni_bridge.cpp`, C++20/CMake): reports its version
  and **refuses to launch** — gameplay is not claimed until the repo
  `native/` engine is linked and device-tested. The UI says so plainly.
- Lifecycle: portrait shell, `gameverse://game/<id>` deep link,
  pause/resume/destroy forwarded to the runtime bridge, shell work
  cancelled on destroy, interrupted downloads resume on next Play.

## Not done / next

- Real native runtime link (engine sources from repo `native/`),
  landscape gameplay surface, server-authoritative room join,
  proximity voice, room chat.
- Generated icon set + design-image parity pass (text glyphs for now),
  thumbnail image loading, screenshots on game details.
- Gradle wrapper is not vendored in this increment; open with Android
  Studio / a local Gradle 8.9+ to generate it. AGP 8.7.3, Kotlin
  2.0.21, Compose BOM 2024.12.01, compileSdk/targetSdk 35, minSdk 24.
- No compile/device verification yet: the build VM has no JDK,
  kotlinc, Gradle, or Android SDK. First Studio build may surface
  small fixes; do not ship from this state.
