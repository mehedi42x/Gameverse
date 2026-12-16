# Making a GameVerse game (scene format v4)

Every playable GameVerse game is made by a developer account and published
from the website. No game is built into the Android app: the app downloads
the published scene your game deployed and plays it with the platform
engine. Gameplay happens in the Android app; the website is for accounts,
Studio, deploying and publishing.

Scene format **v4** lets you make more than parkour — collect games,
adventures, obbies, or a mix — from one JSON scene: platforms, placed
objects (trees, houses, coins, NPCs, enemies, doors, signs…), object
animations, touch logic, trigger zones, sky/fog and win rules. It is
backward compatible: **v3 scenes keep working unchanged** (see
[Compatibility](#compatibility)).

> **Two things are never yours to change** — see
> [Protected: character and controls](#protected-character-and-controls).
> The Boy/Girl character (model, rig, movement, animation, speed, jump)
> and the game controls/HUD (joystick, jump, camera, chat and settings
> buttons) are completely platform/engine-controlled. A scene that tries
> to change them is **rejected at deploy** with an error naming the field.

## Quick start (Studio workflow)

1. Sign in on the website and enable developer access on your account.
2. Create a game (title, description, category). It starts as a draft —
   players cannot see it yet.
3. Open the game in **Studio**. Start from a template (parkour, collect,
   adventure or obby — the same templates as below) or import a scene JSON
   file / paste scene JSON.
4. Place platforms, checkpoints, objects and triggers; set each object's
   texture, animation and touch logic; set sky, lives, timer and the win
   condition. Use the preview to check spawn, jumps and spacing.
5. **Deploy** a version. Versions look like `1.0.0`, `1.1.0`, `2.0.0` and
   must be unique per game. The backend validates the scene (this whole
   document is that contract) and stores it as *in review*.
6. **Publish** the version. Only then can players fetch and play it in the
   app. Publishing a newer version supersedes the old one; you can also
   unpublish/republish or edit the game's title/description from the
   website.
7. Test on a real phone in the app before announcing it. To fix or extend
   the game, deploy a new version — never expect players' installed copies
   to change without a new published version.

You can also deploy by API instead of Studio:
`POST /api/developer/games/:id/versions` with `{ version, scene, manifest? }`
(owner + developer access required), then
`POST /api/developer/games/:id/publish` with `{ versionId }`.
Players/app read `GET /api/games/:id/scene` (published games only).
Scene JSON is limited to 2 MB.

## Coordinates and units

- 1 unit ≈ 1 metre. `y` is up. Courses usually run towards `+z`, but any
  layout works.
- A **platform** `{x, y, z, w, d, h}` is centred on `x`/`z`; `y` is its
  base, so the walkable top is at `y + h`. `w` = width (x), `d` = depth
  (z), `h` = height (y).
- An **object** `{x, y, z}` is positioned by its centre; `sx, sy, sz` are
  its size in each axis. Put a coin's centre about 1 unit above the
  platform top so the player touches it by walking through it.
- `spawn`, `checkpoints` and trigger centres are points `{x, y, z}`.
  Spawn/checkpoint `y` should be just above the platform top.
- `voidY` is the fall line: falling below it respawns the player at the
  last checkpoint (or spawn). Set it well below your lowest platform,
  e.g. `-20`.
- `rotY` is rotation around the vertical axis, in **degrees**
  (`0`, `45`, `90`, `180`…).

## Scene v4 schema

```jsonc
{
  "format": "3d",            // required for v3/v4
  "version": 4,              // 4 = this format; 3 or absent = v3
  "spawn": { "x": 0, "y": 11, "z": -2 },
  "platforms": [ /* 1-5000 */ ],
  "checkpoints": [ /* 0-200 points */ ],
  "finish": { "x": 0, "y": 10, "z": 40, "w": 5, "d": 5, "h": 4 }, // optional in v4
  "voidY": -20,
  "sky": { "color": "#87ceeb", "fog": 120 },
  "objects": [ /* 0-2000, see below */ ],
  "triggers": [ /* 0-200, see below */ ],
  "rules": { "winCondition": "finish", "lives": 3, "timerSec": 0 }
}
```

| Field | Required | Rules |
|---|---|---|
| `format` | yes (v4) | Must be `"3d"` for version 3 and 4. |
| `version` | yes (v4) | `4`. (`3` or absent = v3; anything else is rejected.) |
| `spawn` | yes | `{x, y, z}` finite, each within ±1,000,000. |
| `platforms` | yes | 1–5,000 × `{x, y, z, w, d, h, color?}`; `0 < w, d, h ≤ 100,000`; `color` string ≤ 32 chars (use hex). |
| `checkpoints` | no | 0–200 × `{x, y, z}`. |
| `finish` | no in v4 | `{x, y, z, w, d, h, color?}`, same bounds as a platform. Required in v3. Needed in practice if `winCondition` is `"finish"`. |
| `voidY` | no | Finite number within ±1,000,000. |
| `sky` | no | `{color, fog}` — see below. |
| `objects` | no | 0–2,000 placed objects — see below. |
| `triggers` | no | 0–200 trigger zones — see below. |
| `rules` | no | Win condition, lives, timer — see below. |

### Sky

| Field | Rules | Meaning |
|---|---|---|
| `sky.color` | Hex colour: `#rgb`, `#rrggbb` or `#rrggbbaa` | Sky/background colour, e.g. `"#87ceeb"`. Named colours like `"skyblue"` are rejected. |
| `sky.fog` | Number 0–100,000 | Fog visibility distance in units. `0` = no fog; smaller = thicker fog (e.g. `40` for a spooky map, `200` for a clear day). |

### Objects

Each object is one placed thing in the world:

```jsonc
{
  "id": "coin-1",                 // unique string, 1-64 chars
  "type": "coin",                 // see type table
  "x": 0, "y": 11, "z": 6,        // centre, each within ±1,000,000
  "sx": 1, "sy": 1, "sz": 1,     // size, 0 < s ≤ 10,000
  "rotY": 45,                     // degrees, within ±36,000
  "color": "#f59e0b",             // string ≤ 32 chars, use hex
  "texture": "none",              // see texture table
  "solid": false,                 // true = collides/blocks, false = walk through
  "animation": { "kind": "spin", "axis": "y", "distance": 0, "speed": 90 },
  "logic": { "onTouch": "collect", "amount": 1, "message": "", "target": "" }
}
```

`id`, `sx/sy/sz`, `rotY`, `color`, `texture`, `solid`, `animation` and
`logic` may be omitted (sensible defaults apply), but Studio always writes
them, and writing them explicitly is recommended. `type` and `x/y/z` are
required. Ids must be unique — teleport targets refer to them.

**Object types** (`type` must be one of these):

| Type | Typical use |
|---|---|
| `box` | Blocks, crates, lava/water pads, walls, moving platforms |
| `sphere` | Balls, orbs, boulders |
| `cylinder` | Pillars, barrels, towers |
| `cone` | Spikes, roofs, markers |
| `tree` | Scenery (usually `solid: true`) |
| `house` | Buildings, villages, adventure scenes |
| `rock` | Scenery, obstacles |
| `coin` | Collectable (pair with `logic.onTouch: "collect"`) |
| `star` | Collectable / bonus / goal marker |
| `npc` | A character-like figure that talks (`onTouch: "message"`) |
| `enemy` | A hazard that moves (`animation: move`) and hurts (`onTouch: "damage"`) |
| `door` | Portal/entrance (pair with `onTouch: "teleport"`) |
| `sign` | Readable sign (`onTouch: "message"`) |

**Textures** (`texture` must be one of these; they are platform-drawn
patterns, you cannot upload your own):
`none`, `grass`, `brick`, `wood`, `stone`, `metal`, `water`, `lava`,
`checker`.

**Animation** (`animation.kind` must be one of these):

| Kind | Effect | `axis` | `distance` | `speed` |
|---|---|---|---|---|
| `none` | Static | — | — | — |
| `spin` | Rotates in place | Rotation axis `x`/`y`/`z` | ignored | Degrees per second (e.g. `90`) |
| `bob` | Floats up/down gently | Usually `y` | Amplitude in units (e.g. `0.3`) | Units per second |
| `move` | Slides back and forth (moving platform, patrolling enemy) | Travel axis | Travel distance in units | Units per second |
| `bounce` | Hops repeatedly | Usually `y` | Hop height in units | Units per second |
| `swing` | Pendulum (hammer head below pivot at object centre) | — | Arm length in units | Peak tip speed; `amplitude` = swing radians (≤3.2) |

`animation.phase` (seconds) offsets any animation so copies do not move
in sync. Moving solid objects carry a standing player.

**Parkour objects & fields** (generic, game-declared): types `island`
(floating island, `color` top / `color2` underside), `spike`, `hammer`
(pair with `swing` + `kill`), `crystal`, `cloud`, `ladder` (climbable),
`spring` (pair with `logic.onTouch: "spring"`), `gate`, `balloon`.
Object fields: `color2` (accent colour), `cycle: {period, on, phase?}`
(timed/disappearing platform or gate — solid+visible for `on` seconds
of every `period`, blinking warning before it vanishes), `crumble: true`
(platform drops ~0.85s after being stood on, reforms after 2.6s),
`climb: true` (hold forward/jump to climb). Scene field
`stages: [{name, fromCheckpoint}]` drives the stage HUD + progress bar;
checkpoint activation shows a toast and never resets.

Bounds: `axis` ∈ `x, y, z`; `distance` within ±100,000; `speed` within
±10,000. Negative distance/speed reverses direction. An object's own
`animation.speed` is yours to set — it is not the protected character
speed.

**Touch logic** (`logic.onTouch` must be one of these):

| `onTouch` | Effect when the player touches the object | Uses |
|---|---|---|
| `none` | Nothing (pure scenery) | — |
| `collect` | Object is collected; score/collect count increases | `amount` = points/count added (e.g. `1`) |
| `damage` | Player takes damage (lava, spikes, enemies) | `amount` = damage (e.g. `1`), optional `message` |
| `heal` | Player recovers (hearts, fountains) | `amount` = healing |
| `win` | Player wins immediately (goal star, trophy) | optional `message` |
| `lose` | Player loses (trap, void portal) | optional `message` |
| `teleport` | Player is moved to another object | `target` = destination object's `id` |
| `message` | Shows a message (signs, NPC dialogue) | `message` = text shown |
| `kill` | Hazard death: respawn at last checkpoint, death counted, brief invulnerability | optional `message` |
| `spring` | Launch pad: player is thrown upward | `amount` = launch velocity (e.g. `11.5`) |

Bounds: `amount` within ±1,000,000; `message` ≤ 500 characters;
`target` ≤ 128 characters. For `teleport`, place the destination object
(e.g. a `door` or `sign`) where the player should arrive, and set
`target` to its `id`.

### Triggers

Invisible zones that fire when the player enters the radius:

```jsonc
{ "x": 0, "y": 11, "z": 16, "r": 5, "action": "message", "message": "Almost there!" }
```

| Field | Rules |
|---|---|
| `x, y, z` | Centre, each within ±1,000,000 |
| `r` | Radius, `0 < r ≤ 10,000` (a few units is typical) |
| `action` | String 1–64 chars. Use the same words as `logic.onTouch`: `message`, `win`, `lose`, `damage`, `heal`, `collect`, `teleport`, `none` |
| `message` | ≤ 500 characters, shown for `message` (and as flavour text otherwise) |

At most 200 triggers. Use them for story beats ("You found the village"),
warnings, secret areas and goal zones that have no visible object.

### Rules

```jsonc
{ "winCondition": "collect_all", "lives": 3, "timerSec": 300, "scoreTarget": 500 }
```

| Field | Rules | Meaning |
|---|---|---|
| `winCondition` | `finish`, `collect_all` or `reach_score` | How the player wins (below) |
| `lives` | Integer 1–99 | Lives before game over |
| `timerSec` | 0–86,400 | Time limit in seconds; `0` = no timer |
| `scoreTarget` | `0 < scoreTarget ≤ 1,000,000,000` | Score needed for `reach_score` |

Win conditions:

- **`finish`** — reach the `finish` gate. Your scene needs a `finish`
  (the backend allows omitting it in v4, but then nobody can win).
- **`collect_all`** — collect every `collect` object (coins/stars). No
  `finish` needed; make sure at least one collectable exists and all of
  them are reachable.
- **`reach_score`** — reach `scoreTarget` points from `collect` amounts.
  Set `scoreTarget` and make the total available `amount` at least that.

`lives` and `timerSec` combine with any win condition: run out of lives
or time and the run ends.

## Templates

Copy one, change positions/colours, deploy. All four are valid v4 scenes.

### 1. Parkour (reach the finish)

```json
{
  "format": "3d", "version": 4,
  "spawn": { "x": 0, "y": 11, "z": -2 },
  "platforms": [
    { "x": 0, "y": 8.8, "z": 0, "w": 9, "d": 9, "h": 1.2, "color": "#7c3aed" },
    { "x": 0, "y": 9.3, "z": 10, "w": 5, "d": 5, "h": 1.2, "color": "#2563eb" },
    { "x": 5, "y": 9.8, "z": 18, "w": 5, "d": 5, "h": 1.2, "color": "#0891b2" },
    { "x": 0, "y": 10.3, "z": 27, "w": 7, "d": 7, "h": 1.2, "color": "#16a34a" }
  ],
  "checkpoints": [{ "x": 0, "y": 11.5, "z": 10 }],
  "finish": { "x": 0, "y": 11.5, "z": 27, "w": 5, "d": 5, "h": 4, "color": "#f59e0b" },
  "voidY": -20,
  "sky": { "color": "#87ceeb", "fog": 200 },
  "objects": [
    { "id": "star-1", "type": "star", "x": 5, "y": 12, "z": 18, "sx": 1, "sy": 1, "sz": 1,
      "rotY": 0, "color": "#facc15", "texture": "none", "solid": false,
      "animation": { "kind": "spin", "axis": "y", "distance": 0, "speed": 120 },
      "logic": { "onTouch": "collect", "amount": 10, "message": "", "target": "" } }
  ],
  "triggers": [],
  "rules": { "winCondition": "finish", "lives": 3, "timerSec": 0 }
}
```

Keep gaps jumpable: the character's jump is platform-fixed, so test every
gap in preview/on device instead of trying to make the character jump
higher — you cannot (see Protected, below). Long courses are fine:
platforms may number in the thousands.

### 2. Collect (collect every coin, no finish gate)

```json
{
  "format": "3d", "version": 4,
  "spawn": { "x": 0, "y": 11, "z": -8 },
  "platforms": [
    { "x": 0, "y": 9.4, "z": 4, "w": 30, "d": 36, "h": 1.2, "color": "#16a34a" }
  ],
  "checkpoints": [],
  "voidY": -20,
  "sky": { "color": "#bae6fd", "fog": 160 },
  "objects": [
    { "id": "coin-1", "type": "coin", "x": 0, "y": 11.6, "z": 0, "sx": 1, "sy": 1, "sz": 1,
      "rotY": 0, "color": "#f59e0b", "texture": "none", "solid": false,
      "animation": { "kind": "spin", "axis": "y", "distance": 0, "speed": 90 },
      "logic": { "onTouch": "collect", "amount": 1, "message": "", "target": "" } },
    { "id": "coin-2", "type": "coin", "x": -8, "y": 11.6, "z": 8, "sx": 1, "sy": 1, "sz": 1,
      "rotY": 0, "color": "#f59e0b", "texture": "none", "solid": false,
      "animation": { "kind": "spin", "axis": "y", "distance": 0, "speed": 90 },
      "logic": { "onTouch": "collect", "amount": 1, "message": "", "target": "" } },
    { "id": "coin-3", "type": "coin", "x": 8, "y": 11.6, "z": 14, "sx": 1, "sy": 1, "sz": 1,
      "rotY": 0, "color": "#f59e0b", "texture": "none", "solid": false,
      "animation": { "kind": "bob", "axis": "y", "distance": 0.3, "speed": 1 },
      "logic": { "onTouch": "collect", "amount": 1, "message": "", "target": "" } },
    { "id": "tree-1", "type": "tree", "x": -11, "y": 12.6, "z": 16, "sx": 2, "sy": 4, "sz": 2,
      "rotY": 30, "color": "#15803d", "texture": "grass", "solid": true,
      "animation": { "kind": "none", "axis": "y", "distance": 0, "speed": 0 },
      "logic": { "onTouch": "none", "amount": 0, "message": "", "target": "" } }
  ],
  "triggers": [
    { "x": 0, "y": 11, "z": 4, "r": 6, "action": "message", "message": "Collect every coin!" }
  ],
  "rules": { "winCondition": "collect_all", "lives": 3, "timerSec": 120 }
}
```

### 3. Adventure (village, NPC, door teleport, heal)

```json
{
  "format": "3d", "version": 4,
  "spawn": { "x": 0, "y": 11, "z": -10 },
  "platforms": [
    { "x": 0, "y": 9.4, "z": 6, "w": 36, "d": 44, "h": 1.2, "color": "#65a30d" },
    { "x": 0, "y": 9.4, "z": 44, "w": 16, "d": 16, "h": 1.2, "color": "#a16207" }
  ],
  "checkpoints": [{ "x": 0, "y": 11, "z": 18 }],
  "finish": { "x": 0, "y": 10.6, "z": 48, "w": 6, "d": 6, "h": 4, "color": "#f59e0b" },
  "voidY": -20,
  "sky": { "color": "#fde68a", "fog": 90 },
  "objects": [
    { "id": "house-1", "type": "house", "x": -9, "y": 13.1, "z": 8, "sx": 6, "sy": 5, "sz": 6,
      "rotY": 15, "color": "#b45309", "texture": "brick", "solid": true,
      "animation": { "kind": "none", "axis": "y", "distance": 0, "speed": 0 },
      "logic": { "onTouch": "message", "amount": 0, "message": "The old mill house.", "target": "" } },
    { "id": "npc-1", "type": "npc", "x": -3, "y": 11.6, "z": 4, "sx": 1, "sy": 2, "sz": 1,
      "rotY": 0, "color": "#0ea5e9", "texture": "none", "solid": true,
      "animation": { "kind": "bounce", "axis": "y", "distance": 0.15, "speed": 1 },
      "logic": { "onTouch": "message", "amount": 0,
        "message": "Take the purple door to the treasure yard!", "target": "" } },
    { "id": "sign-1", "type": "sign", "x": 3, "y": 11.6, "z": -4, "sx": 2, "sy": 2, "sz": 0.3,
      "rotY": 0, "color": "#92400e", "texture": "wood", "solid": true,
      "animation": { "kind": "none", "axis": "y", "distance": 0, "speed": 0 },
      "logic": { "onTouch": "message", "amount": 0, "message": "Welcome to Coin Village", "target": "" } },
    { "id": "door-1", "type": "door", "x": 6, "y": 12.1, "z": 16, "sx": 2, "sy": 3, "sz": 0.4,
      "rotY": 0, "color": "#7c3aed", "texture": "wood", "solid": false,
      "animation": { "kind": "none", "axis": "y", "distance": 0, "speed": 0 },
      "logic": { "onTouch": "teleport", "amount": 0, "message": "", "target": "door-2" } },
    { "id": "door-2", "type": "door", "x": 0, "y": 12.1, "z": 40, "sx": 2, "sy": 3, "sz": 0.4,
      "rotY": 180, "color": "#7c3aed", "texture": "wood", "solid": false,
      "animation": { "kind": "none", "axis": "y", "distance": 0, "speed": 0 },
      "logic": { "onTouch": "message", "amount": 0, "message": "The treasure yard!", "target": "" } },
    { "id": "fountain", "type": "cylinder", "x": 9, "y": 11.1, "z": 2, "sx": 3, "sy": 1, "sz": 3,
      "rotY": 0, "color": "#38bdf8", "texture": "water", "solid": false,
      "animation": { "kind": "bob", "axis": "y", "distance": 0.1, "speed": 0.5 },
      "logic": { "onTouch": "heal", "amount": 1, "message": "You feel refreshed.", "target": "" } }
  ],
  "triggers": [
    { "x": 0, "y": 11, "z": 24, "r": 5, "action": "message", "message": "The path continues north." }
  ],
  "rules": { "winCondition": "finish", "lives": 5, "timerSec": 0 }
}
```

### 4. Obby (lava, moving platform, patrolling enemy, timer)

```json
{
  "format": "3d", "version": 4,
  "spawn": { "x": 0, "y": 11, "z": -2 },
  "platforms": [
    { "x": 0, "y": 8.8, "z": 0, "w": 9, "d": 9, "h": 1.2, "color": "#334155" },
    { "x": 0, "y": 8.8, "z": 22, "w": 12, "d": 12, "h": 1.2, "color": "#334155" },
    { "x": 0, "y": 9.8, "z": 38, "w": 8, "d": 8, "h": 1.2, "color": "#16a34a" }
  ],
  "checkpoints": [{ "x": 0, "y": 10.5, "z": 22 }],
  "finish": { "x": 0, "y": 11, "z": 38, "w": 5, "d": 5, "h": 4, "color": "#f59e0b" },
  "voidY": -20,
  "sky": { "color": "#1e293b", "fog": 60 },
  "objects": [
    { "id": "ferry", "type": "box", "x": 0, "y": 9.6, "z": 11, "sx": 4, "sy": 0.6, "sz": 4,
      "rotY": 0, "color": "#f97316", "texture": "metal", "solid": true,
      "animation": { "kind": "move", "axis": "z", "distance": 5, "speed": 1.5 },
      "logic": { "onTouch": "none", "amount": 0, "message": "", "target": "" } },
    { "id": "lava-1", "type": "box", "x": -3, "y": 10.2, "z": 22, "sx": 4, "sy": 0.4, "sz": 8,
      "rotY": 0, "color": "#ef4444", "texture": "lava", "solid": false,
      "animation": { "kind": "bob", "axis": "y", "distance": 0.1, "speed": 0.8 },
      "logic": { "onTouch": "damage", "amount": 1, "message": "Hot lava!", "target": "" } },
    { "id": "enemy-1", "type": "enemy", "x": 3, "y": 11, "z": 22, "sx": 1.2, "sy": 2, "sz": 1.2,
      "rotY": 0, "color": "#dc2626", "texture": "checker", "solid": false,
      "animation": { "kind": "move", "axis": "z", "distance": 4, "speed": 1.5 },
      "logic": { "onTouch": "damage", "amount": 1, "message": "Ouch!", "target": "" } },
    { "id": "spikes", "type": "cone", "x": 0, "y": 10.6, "z": 31, "sx": 3, "sy": 1.2, "sz": 3,
      "rotY": 0, "color": "#94a3b8", "texture": "metal", "solid": false,
      "animation": { "kind": "none", "axis": "y", "distance": 0, "speed": 0 },
      "logic": { "onTouch": "damage", "amount": 1, "message": "", "target": "" } }
  ],
  "triggers": [],
  "rules": { "winCondition": "finish", "lives": 3, "timerSec": 180 }
}
```

Mix freely: a parkour course with coins and a `reach_score` rule, an
adventure with lava and enemies, a collect game with a timer — the
backend only checks that the scene is well-formed, safe and within limits.

## Protected: character and controls

These are platform/engine-owned for every game, with no exceptions and no
developer override:

- **Boy/Girl character** — exactly two default characters. Their model,
  rig, movement, animation, walk/run speed, jump and gravity are
  platform-controlled. Players choose Boy or Girl on their account; your
  game cannot replace, reskin, speed up, slow down or re-animate them.
- **Game controls and HUD** — the joystick, jump button, camera control,
  chat button, settings button and every other HUD control are completely
  engine-controlled. Your game cannot change, remove, hide, move or
  replace them through the scene, the package/manifest or object logic.

Deploy **rejects** (HTTP 400, nothing is silently stripped) any scene or
manifest containing override fields, wherever they appear — top level,
inside `rules`, inside an object's `logic`, anywhere. Examples that are
rejected:

```jsonc
{ "rules": { "winCondition": "finish", "speed": 20 } }        // ✗ character speed
{ "rules": { "jumpPower": 30 } }                              // ✗ jump
{ "gravity": -5 }                                             // ✗ gravity
{ "character": "robot" }                                      // ✗ character
{ "model": "custom.glb" }  { "rig": "custom" }                // ✗ model/rig
{ "movement": "custom" }   { "animation": "custom" }          // ✗ movement/animation
{ "controls": { "joystick": false } }                         // ✗ controls
{ "hud": { "chat": false } }                                  // ✗ HUD
{ "joystick": "custom" }  { "buttons": [] }  { "input": {} }  // ✗ input
```

Key matching ignores case and `_`/`-`, so `jump_power`, `WalkSpeed` and
`chat_button` are rejected too. The error message names the exact field
to remove, e.g. `scene.rules.speed is protected: …`.

What you *can* control instead: level layout and difficulty (gap sizes,
platform heights, hazards), object animations (`objects[].animation`,
including its `speed` — that animates your object, not the character),
lives, timer, win condition, sky/fog, messages and teleport destinations.
A sign or NPC message that merely *mentions* the joystick or jump button
is fine — only override fields are blocked.

## Compatibility

- **v3** (`format: "3d"`, `version: 3` or no `version`): platforms,
  checkpoints, required `finish`, `voidY`. Deploys and plays exactly as
  before; existing published v3 games (e.g. parkour courses) are
  unaffected.
- **Legacy 2D** (no `format`, or `format: "2d"`): still accepted as
  before, `finish` required.
- **v4** adds `sky`, `objects`, `triggers`, `rules` and makes `finish`
  optional. If you use v4 fields, set `"version": 4` — the backend
  validates those fields whenever they are present, but the app uses the
  version to know how to play the scene.
- Unknown extra fields are ignored by validation (except protected
  override fields, which are always rejected), so do not rely on
  undocumented fields doing anything.

## Limits at a glance

| Thing | Limit |
|---|---|
| Scene JSON size | 2 MB |
| Platforms | 1–5,000 |
| Objects | 0–2,000, unique ids |
| Checkpoints | 0–200 |
| Triggers | 0–200, radius ≤ 10,000 |
| Coordinates | within ±1,000,000 |
| Platform size | `0 < w, d, h ≤ 100,000` |
| Object size | `0 < sx, sy, sz ≤ 10,000` |
| `rotY` | within ±36,000 degrees |
| Animation `distance` / `speed` | within ±100,000 / ±10,000 |
| Logic `amount` | within ±1,000,000 |
| `message` / `target` | ≤ 500 / ≤ 128 characters |
| `sky.fog` | 0–100,000 |
| `rules.lives` / `timerSec` / `scoreTarget` | 1–99 / 0–86,400 / ≤ 1,000,000,000 |

## Honest limits

- **Data, not code.** A game is one scene JSON interpreted by the platform
  engine. There is no custom scripting, no uploaded models, textures or
  audio, and no way to add behaviour beyond the object types, animations
  and touch logic listed here. `npc`/`enemy` are placed objects with
  animation + touch logic, not scripted AI.
- **One scene per version.** Use doors/teleports and triggers to fake
  areas within the scene; there are no multi-level packages yet.
- **Character and controls are fixed** (above). Design difficulty around
  the platform jump/speed; if a gap is impossible, shrink the gap.
- **Limits are ceilings, not targets.** 2,000 objects will deploy, but a
  phone still has to render them — keep counts and sizes reasonable and
  test on a real device, in the app, before publishing widely.
- **Backend acceptance ≠ old app support.** The backend accepting a v4
  scene does not make an older APK render v4 objects/logic. Players need
  an app version that supports scene v4; test your published game in the
  current app.
- Multiplayer rooms, proximity voice, room chat and the GV/G-coin economy
  are separate platform systems; they are not configured from scene JSON.

## Troubleshooting deploy errors

| Error contains | Fix |
|---|---|
| `scene.version must be 3 or 4` | Set `"version": 4` (and `"format": "3d"`), or remove `version` for a v3 scene. |
| `scene.objects[i].type must be one of: …` | Use a listed object type; custom types do not exist. |
| `scene.objects must be an array of at most 2000` | Reduce/merge objects. |
| `… is protected: …` / `… engine-controlled …` | Remove that field — character/controls cannot be changed (see Protected). |
| `scene.sky.color must be a hex colour` | Use e.g. `"#87ceeb"`, not a colour name. |
| `scene.finish must be …` | In v3 `finish` is required; in v4 include a valid `finish` or omit it entirely. |
| `Version x.y.z already exists` | Deploy under a new version number. |
| `scene JSON is over 2MB` | Reduce platforms/objects or shorten messages. |

## Pre-publish checklist

- [ ] Spawn stands on a platform; every gap is jumpable; `voidY` is below
      the lowest platform.
- [ ] Win condition is actually winnable (`finish` present /
      collectables reachable / `scoreTarget` attainable).
- [ ] Checkpoints are on safe ground; teleport `target` ids exist.
- [ ] No protected character/control fields anywhere in the scene.
- [ ] Deployed a new unique version, published it, and played it start to
      finish in the Android app on a real phone.
