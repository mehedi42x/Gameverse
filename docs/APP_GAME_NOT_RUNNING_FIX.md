# App game not running fix

Live API/package verified: FarmVerse v2.6.0 + Sky Parkour v3.0.0 manifests/download/hash OK.
Headless launch simulation (DOM/WebGL stub, real live packages): both startGame=true, gameScreen, frames run.

Fixes in apps/android/www/index.html:
- Package dual-write: Capacitor Filesystem + localStorage copy (<2MB); read falls back to localStorage and handles Blob data from Android WebView. A native-plugin read failure no longer silently stops launch.
- directDownloadAndPlay: launchInstalled=false now retries once with toast, then honest error (previously silent no-op = game does not run).
- startGame: re-acquire WebGL context if null, reset stale popupOpen, reset watchdog timestamp.
- playGame: Play button always re-enabled + loading hidden on error.

Upload apps/android/www/index.html + this doc, APK rebuild, phone test Play FarmVerse + Sky.
