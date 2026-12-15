# Sky Parkour — The Long Run 3D

A very long **3D third-person** parkour course: **1,400 floating platforms**
that turn left/right and climb/drop through 10 sections over the void,
**27 checkpoint flags** (every 50 platforms, on green pads) and a gold
FINISH gate. Falling respawns the player at the last checkpoint; the score
is the fastest completion time (best time is kept on the device).

Controls (platform-controlled Boy/Girl character): virtual joystick to
move, drag the screen to orbit the third-person camera, jump button;
keyboard WASD/arrows + Space, Shift to sprint, mouse drag for camera.
Movement is relative to the camera.

Sections, in order: Warm-up flats → First gaps → Rolling hills →
Stair climbs → Narrow ledges → High drops → Long jumps → Precision steps →
Sky stairs → Final gauntlet. Difficulty ramps up: gaps widen, platforms
narrow, height changes and lateral offsets grow, turns sharpen.

## How long does it take? (~30+ minutes)

Runtime physics (Android app, units ~metres): walk 6.2 u/s, sprint 9 u/s,
gravity 22 u/s², jump velocity 8.6 u/s, player AABB 0.7×1.8.
Max jump height ≈ 1.68u; same-level airtime ≈ 0.78 s; max walk jump
distance ≈ 4.85u. The generator asserts every jump is makeable **at walk
speed** (no sprint required) including lateral offset: worst
edge-to-edge gap = 75% of max walk distance at that height change,
worst rise = 65% of max jump height. A projectile simulation of all
1,399 consecutive jumps at walk speed lands every one.

- Course path length: **10,554 units**.
- Pure sprinting the path with zero mistakes: 10,554 / 9 ≈ **19.5 minutes**
  — a theoretical floor no real run reaches, since every one of the 1,400
  platforms needs a jump, landing, camera turn and re-aim.
- Pure walking: ≈ **28.4 minutes**.
- Typical player (touch controls): ≈1.4 s per platform on average
  (run-up, jump, land, turn camera, line up the next) → 1,400 × 1.4 s ≈
  **32.7 minutes before counting falls**. Falls send you back to the last
  checkpoint (up to 50 platforms), so a first completion realistically
  takes **33–50 minutes**. An expert speedrun would be faster; that is
  expected.

Regenerate deterministically with `node scripts/generate-parkour.mjs`
(it rewrites `scene.json` and prints the stats above).

## Scene format v3

```json
{ "format": "3d",
  "spawn": {"x":0,"y":10,"z":-2},
  "platforms": [{"x":0,"y":8.8,"z":0,"w":9,"d":9,"h":1.2,"color":"#7c5cff"}],
  "checkpoints": [{"x":0,"y":10,"z":300}],
  "finish": {"x":0,"y":10,"z":600,"w":5,"d":5,"h":4},
  "voidY": -20 }
```

Platform `x`/`z` are the box **center**, `y` is the box base, top = `y+h`.
Spawn/checkpoint `y` is the player's feet height. The API validates this
shape (1–5,000 platforms, ≤200 checkpoints, ≤2 MB) and still accepts
legacy 2D scenes, but the app's runtime is 3D: a 2D scene shows an
"old 2D scene" message instead of playing.

## Deploying (developer account — no inbuilt game)

**This game is NOT built into the Android app.** Owner rule: the app
contains no inbuilt game — every game must be deployed from a developer
account. Sky Parkour is deployed like any other developer game:

1. Log in on the website and enable developer access (same account as player).
2. Developer Portal → create a game draft titled **Sky Parkour**
   (or open the existing game to deploy a new version of it).
3. In that game's **Deploy a version** form, upload `scene.json` from this
   folder (version `3.0.0`) and deploy. The manifest is auto-built from the
   game title with the protected Boy/Girl character system.
4. Click **Publish** on the deployed version (this supersedes v2.0.0).
5. The game then appears in the Android app's Games list; tapping Play
   fetches `GET /api/games/:id/scene` and runs the platform's generic 3D
   third-person runtime on this scene data.

- `manifest.json` — reference game metadata (v3.0.0). `maxPlayers: 50` is
  the platform room target; the current runtime build is single-player in
  the Android app.
- `scene.json` — spawn point, 1,400-platform 3D layout, 27 checkpoints,
  finish gate and void level. This file is the deployable source of truth;
  it is not embedded in the app.

Characters are the protected platform Boy/Girl: players choose one, and
movement/animation stay platform-controlled, as in every GameVerse game.
The character is currently a box-built figure with procedural limb-swing
animation (not a rigged 3D model yet). Gameplay is Android-app only; the
website is for account/developer/download.
