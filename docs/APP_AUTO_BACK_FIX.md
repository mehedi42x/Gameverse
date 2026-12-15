# App auto-back fix (Play → game opens → auto back to details)

## Root cause
The only path back to the details page during launch/gameplay was
`launchFailure()`, and it was triggered far too easily:

1. The global `error` / `unhandledrejection` handler turned **any**
   runtime error or rejected promise while launching/in-game into
   `launchFailure()`. During launch those fire for non-fatal async
   subsystems (lobby/voice/farm-server network, asset loads,
   orientation promises, ResizeObserver noise) — so Play opened the
   game and it immediately bounced back to details.
2. `frame()` exited the game on the **first** render exception
   (e.g. chunked geometry build racing the orientation resize).
3. Async `openDetails()` callers (deep link, loadGames pending id,
   invite accept) could resolve after Play and bounce out of game.

Reproduced headless (DOM/WebGL stub, real FarmVerse v2.6.0 package):
startGame=true, frames ran, then one transient rejection →
`detailsScreen`, game=null. Same for a transient error event.

## Fix (apps/android/www/index.html, no retry workaround)
- Global handler: log only, never exit a launching/running game.
  Fatal paths stay handled where they occur.
- `frame()`: skip a bad frame, keep loop; exit only after 180
  consecutive failing frames (~3s persistent = truly unplayable),
  with the real error toast.
- `openDetails(id, force)`: ignored while launching/in-game; only
  fatal `launchFailure()` passes `force=true`.

## Verified
Headless FarmVerse: start, frames, resize, transient rejection,
transient error, 5 transient frame errors, async openDetails —
stays on `gameScreen` throughout. `node --check` OK.
Not device-tested by assistant; phone Play test still needed.

Upload: `apps/android/www/index.html` + this doc → APK rebuild.
