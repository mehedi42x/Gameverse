# FarmVerse

A cozy **3D third-person farming game**: buy seeds at the seed shop with
**Farm Coins**, plant them on **24 small plots** (12 free, 12 purchasable expansion) in the fenced field, wait for
them to grow, harvest, and sell at the farmers market. Selling earns
Farm Coins and progress toward unlocking better crops (16 crops incl. 6 premium, unlock levels 1–16; rare golden ×5 / diamond ×20 mutations). Open-ended: no timer, no finish gate, no lives/health bar.

Farm Coins are this game's own in-game currency only — not GV Coin and
not real money. Starting balance: **500 Farm Coins**.

Controls (platform-controlled Boy/Girl character): virtual joystick to
move, drag the screen to orbit the third-person camera, jump button;
keyboard WASD/arrows + Space, Shift to sprint, mouse drag for camera.
Movement is relative to the camera.

## The farm

Ground is one big grass meadow (96×72, top at `y=0`, so you simply walk
everywhere) with dirt paths, under a blue sky:

- **Farmhouse** (north-west) — you spawn on the path in front of it.
- **Seed shop** (north-east, blue) — interaction point on the path in
  front of it at `(30, 0, -14)`.
- **Farmers market** (south-east) — interaction point at `(32, 0, 10)`.
- **Barn** (south-west, red) with hay bales and a farmer NPC who gives
  tips.
- **Field** (centre): 12 soil plots in a 4×3 grid inside a wooden fence
  with gaps where the paths cross.
- Scenery: pond with sandy rim, corner hills, 20 trees, 48 flowers,
  signs, crates, sun and drifting clouds. Solid scenery never blocks
  the spawn, plots, shop or market points (the generator asserts this).

## Crops

| Crop | Seed | Sell | Grows in | Yield | Unlock level |
|---|---|---|---|---|---|
| Carrot | 10 | 18 | 3 min | 3 | 1 |
| Potato | 15 | 28 | 4 min | 3 | 2 |
| Tomato | 25 | 48 | 5 min | 4 | 3 |
| Wheat | 20 | 42 | 6 min | 5 | 4 |
| Corn | 35 | 70 | 7 min | 3 | 5 |
| Cabbage | 45 | 95 | 8 min | 2 | 6 |
| Strawberry | 60 | 140 | 10 min | 4 | 7 |
| Pumpkin | 90 | 220 | 12 min | 2 | 8 |
| Sunflower | 110 | 280 | 14 min | 3 | 9 |
| Watermelon | 150 | 400 | 16 min | 2 | 10 |

Prices are Farm Coins per seed / per harvested item; yield is items per
plot. A full field of carrots costs 120 and returns 648 — enough to
start climbing the crop ladder.

## Scene format v4 + `scene.farming`

`scene.json` is a scene **v4** scene (`format: "3d"`, `version: 4`) with
the farming extension the API validates on deploy:

```json
"farming": {
  "enabled": true,
  "currencyName": "Farm Coins",
  "startingCoins": 500,
  "plots": [{ "id": "plot-1", "x": -12, "y": 0, "z": -8 }, "… 12 total"],
  "shop":   { "x": 30, "y": 0, "z": -14 },
  "market": { "x": 32, "y": 0, "z": 10 },
  "crops": [{ "id": "carrot", "name": "Carrot", "seedPrice": 10,
              "sellPrice": 18, "growthSec": 180, "yield": 3,
              "color": "#f97316", "unlockLevel": 1 }, "… 10 total"]
}
```

- `plots[].id/x/z` match the 12 `plot` objects in `objects` 1:1
  (`y` is ground level, 0). `shop`/`market` are walkable interaction
  points in front of the `shop`/`market` buildings; the `barn` object
  type is used for the barn.
- API validation (`validateSceneFarming` in
  `backend/api-worker/src/index.ts`): `enabled` boolean,
  `currencyName` 1–32 chars, `startingCoins` integer 0–100,000,
  1–200 plots with unique ids and bounded coordinates, shop/market
  coordinates, 1–50 crops with unique ids, integer prices ≥ 0,
  `growthSec` 1–86,400, `yield` integer 1–100, `unlockLevel` integer
  1–99, hex `color`. Protected Boy/Girl and engine-control keys
  (`speed`, `jump`, `gravity`, `controls`, `hud`, …) are rejected
  anywhere in the scene, including inside `farming` — crop fields must
  not use those names.
- Platform `y` is the box base (ground top `y=0`); object `x/y/z` is
  the box centre. Dirt roads are segmented platforms (top `y=0.04`, never overlapping)
  so they never block walking. `voidY: -25`, invisible-wall
  `bounds` inside a hedge border, `farming.ownerName: "Mehedi"`, `rules: { "lives": 99 }`, no
  finish, no checkpoints, no timer.

Regenerate deterministically with `node scripts/generate-farmverse.mjs`
(it rewrites `scene.json`, asserts walkability/plot matching, grounded objects, zero unintended overlaps, bounds/owner, and
prints a summary). Backend tests: `backend/api-worker/test/farmverse.test.ts`.

## Deploying (developer account — no inbuilt game)

**This game is NOT built into the Android app.** Owner rule: the app
contains no inbuilt game — every game must be deployed from a developer
account. FarmVerse is deployed like any other developer game:

1. Log in on the website and enable developer access (same account as player).
2. Developer Portal → create a game draft titled **FarmVerse**
   (or open the existing game to deploy a new version of it).
3. In that game's **Deploy a version** form, upload `scene.json` from this
   folder (version `1.2.0`) and deploy. The manifest is auto-built from the
   game title with the protected Boy/Girl character system.
4. Click **Publish** on the deployed version.
5. The game then appears in the Android app's Games list; tapping Play
   fetches `GET /api/games/:id/scene` and runs the platform's generic 3D
   third-person runtime on this scene data.

- `manifest.json` — reference game metadata (v1.2.0). `maxPlayers: 50` is
  the platform room target.
- `scene.json` — spawn, farm layout, objects and the `farming` contract.
  This file is the deployable source of truth; it is not embedded in
  the app.

Characters are the protected platform Boy/Girl: players choose one, and
movement/animation stay platform-controlled, as in every GameVerse game.
Gameplay is Android-app only; the website is for account/developer/download.
