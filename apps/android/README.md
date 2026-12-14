# apps/android

Status: **app-shell core implemented and tested; APK NOT built** (Phase 5).
This environment has no Java/Android SDK, so no APK/AAB exists and nothing
here has run on a real device. Do not claim otherwise.

Implemented (TypeScript core in `src/index.ts`, unit-tested):
- Screen router/state machine: splash, login, register, home, discovery,
  game details, library, profile, friends, notifications, settings,
  voice settings, privacy, character select, game — with auth guards
  (home/discovery/details public; library/profile/friends/settings/game
  require login) and a back stack.
- API client for the Phase 1 API using a Bearer session token.
- Token storage interface: Capacitor Preferences adapter for production
  (never plain localStorage), in-memory implementation for tests. Moving to
  Android Keystore-backed storage is a tracked hardening item.
- Microphone permission gate: the system prompt can only be triggered by an
  explicit user action, never on app start/room join.
- Lifecycle handling: backgrounding pauses a running game; foregrounding
  resumes only if it was running (user pauses are respected).
- Deep links: `gameverse://game/<id>` and screen links, validated.

Native skeleton (source only, not compiled):
- `capacitor.config.ts` — appId `com.gameverse.app`, appName GameVerse.
- `package.json` — pinned `@capacitor/*` 6.x versions (declared, not installed).
- `android/app/src/main/AndroidManifest.xml` — INTERNET + RECORD_AUDIO,
  deep-link intent filter, landscape MainActivity.
- `MainActivity.java` extending Capacitor `BridgeActivity`; strings/colors/
  themes resources. Launcher icon is still a placeholder to be designed
  (adaptive icon foreground/background) before release.

Pending:
- Real app UI screens + runtime canvas bundle in `www/` (placeholder only).
- Debug APK build, real-device testing, release signing/AAB (needs the
  owner's keystore — never commit it).

## Build the debug APK (on a machine with JDK 17 + Android SDK)

```bash
cd apps/android
npm install
npx cap add android        # first time only; generates the Gradle project
# merge permissions/intent filters from android/app/src/main/AndroidManifest.xml
npm run build              # build the web UI bundle into www/ (once it exists)
npx cap sync android
cd android && ./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
```
