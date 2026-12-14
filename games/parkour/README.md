# Sky Parkour — The Long Run

A very long parkour course: **1,400 floating platforms** across 10 sections
over the void, **27 checkpoint flags** (every 50 platforms) and a FINISH
gate. Falling respawns the player at the last checkpoint; the score is the
fastest completion time (best time is kept on the device).

Sections, in order: Warm-up flats → First gaps → Rolling hills → Stair
climbs → Narrow ledges → High drops → Long jumps → Precision steps → Sky
stairs → Final gauntlet. Difficulty ramps up: gaps widen, platforms narrow,
height changes grow.

## How long does it take? (~30+ minutes)

Runtime physics (Android app): run speed 330 u/s, gravity 1700 u/s²,
jump velocity 720 u/s, player 30×46. Max jump height ≈ 152u, max
same-level jump distance ≈ 280u. The generator asserts every jump is
makeable with margin (worst gap = 57% of max distance at that height
change, worst rise = 60% of max jump height).

- Course length: **279,308 units**.
- Pure running at maximum speed with zero mistakes: 279,308 / 330 ≈
  **14.1 minutes** — a theoretical floor no real run reaches, since every
  one of the 1,400 platforms needs a jump, landing and re-aim.
- Typical player (touch controls): ≈1.3 s per platform on average
  (run-up, jump, land, line up the next) → 1,400 × 1.3 s ≈ **30.3 minutes
  before counting falls**. Falls send you back to the last checkpoint
  (up to 50 platforms), so a first completion realistically takes
  **30–45 minutes**. An expert speedrun would be faster; that is expected.

Regenerate deterministically with `node scripts/generate-parkour.mjs`
(it rewrites `scene.json` and prints the stats above).

## Deploying (developer account — no inbuilt game)

**This game is NOT built into the Android app.** Owner rule: the app contains
no inbuilt game — every game must be deployed from a developer account.
Sky Parkour is deployed like any other developer game:

1. Log in on the website and enable developer access (same account as player).
2. Developer Portal → create a game draft titled **Sky Parkour**.
3. In that game's **Deploy a version** form, upload `scene.json` from this
   folder (version `2.0.0`) and deploy. The manifest is auto-built from the
   game title with the protected Boy/Girl character system.
4. Click **Publish** on the deployed version.
5. The game then appears in the Android app's Games list; tapping Play fetches
   `GET /api/games/:id/scene` and runs the platform's generic runtime on this
   scene data. Until it is published, the app shows "No games published yet".

- `manifest.json` — reference game metadata. `maxPlayers: 50` is the platform
  room target; the current runtime build is single-player in the Android app.
- `scene.json` — spawn point, 1,400-platform layout (`x`, top `y`, width `w`,
  height `h`), 27 checkpoints, finish rectangle and void level. This file is
  the deployable source of truth; it is not embedded in the app.

Characters are the protected platform Boy/Girl: players choose one, and
movement/animation stay platform-controlled, as in every GameVerse game.
Gameplay is Android-app only; the website is for account/developer/download.
