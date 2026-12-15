# App "i is not defined" fix (game can't open)

## Root cause
`drawFarm()` in `apps/android/www/index.html` (furrow rows for a
non-empty plot) used an undeclared loop variable:

```js
if (ps.state !== "empty") for (i = -1; i <= 1; i++) ...
```

The app script runs under `"use strict"`, so this throws
`ReferenceError: i is not defined` on every frame as soon as any
in-range plot is prepared/planted. Empty-plot (fresh account) testing
never hit it, which is why earlier headless launches passed. After
180 consecutive failing frames the frame guard exits the game, so on
the owner's phone the game would not open / bounced out with that
error.

Reproduced headless (DOM/WebGL stub, real FarmVerse v2.6.0 package,
30 prepared/planted plots near the player): every frame logged
`frame error N: ReferenceError: i is not defined` at drawFarm →
farmBuildStep → drawFarmCached → draw → frame; direct `drawFarm()`
threw the same error.

## Fix
- `for (var i = -1; i <= 1; i++)` in drawFarm (index.html line 8936).
- New regression scan `scripts/check-app-undeclared.mjs`: Babel scope
  analysis over both app scripts; fails on any undeclared reference.
  `node --check` cannot catch this class of bug.

## Verified
- Static scan before fix: exactly one undeclared name, `i` (3 refs,
  drawFarm furrows). No other undeclared variables in the app.
- Scan after fix: OK. Negative test (bug reintroduced): scan fails
  with the 3 `i` references; restored file passes again.
- Headless FarmVerse (planted/prepared plots): startGame=true,
  30 frames, direct drawFarm — 0 frame errors, stays gameScreen.
- Headless Sky Parkour: startGame=true, 30 frames, 0 errors.
- `node --check` on extracted app script: OK.
- Not device-tested by assistant; phone Play test still needed.

Upload: `apps/android/www/index.html`,
`scripts/check-app-undeclared.mjs`, this doc → APK rebuild →
install → Play FarmVerse.
