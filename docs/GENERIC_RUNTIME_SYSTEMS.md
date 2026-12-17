# Generic Runtime Systems — `scene.runtime` v1

Date: 2026-12-17. Status: **implemented locally, not yet uploaded or
phone-tested.** Runtime v1 is in the app (build stamp
`2026-12-17 generic-runtime`), backend validation and Studio preservation
are implemented, and the five synthetic fixtures under
`games/runtime-fixtures/` pass backend `validateScene` plus the headless
runtime simulation in `scripts/check-generic-runtime.mjs`. Because this
is new engine capability it needs a new APK; game packages then publish
server-side. Fixtures are proof scenes, not published games.

## 1. Owner rule: the app is an OS, not a game

Strict rule, no exceptions:

- The app supplies **no game concept, type, or rules**. It does not know what
  farming, parkour, survival, fighting, shooting, racing, or an RPG is.
- Every concept — health meaning, hunger, rounds, waves, laps, quests,
  prices, win/lose — lives in the **game package**: declarations plus
  formulas plus instruction lists (and, for heavier logic, the existing
  Studio C/C++20 safe-subset bytecode, §13).
- The app only provides **generic runtime APIs** that keep any declared game
  running: rendering, physics, input buttons, HUD slots, entity/component
  storage, timers, audio/VFX playback, save slots, and multiplayer state
  transport. It executes declarations; it never interprets genre.
- The two protected default characters (Boy/Girl), their movement and
  animation, and all engine control buttons stay platform-controlled.
  A game can *attach* behaviour to a button; it can never remove, replace,
  or restyle the engine behaviour (§10, §12).

Consequence: a new genre must be shippable as a new game package with **zero
app changes**. Section 11 proves this by declaration: five synthetic genre
scenes (open-world survival, fighting, shooting, vehicle/racing,
quest/dialogue RPG) expressed entirely in the existing scene format
(`format:"3d"`, `version:4`, spawn/platforms/objects/bounds/rules) plus one
new top-level key, `runtime`.

## 2. Architecture

```
game package (scene.json)
  platforms / objects / bounds / rules        <- existing v4 world geometry
  runtime { ... }                             <- NEW: all game concepts
        |
        v
  publish-time validator (backend)            <- allowlists, caps, cross-refs
        |
        v
  app runtime kernel (generic, genre-blind)
    expression evaluator   instruction interpreter   entity/component store
    physics/collision      AI steering               combat/projectile sim
    inventory/economy      quest/dialogue state      vehicle controller
    terrain/streaming      HUD/input binding         audio/VFX playback
    save slots             multiplayer replication   C++ bytecode bridge
        |
        v
  existing renderer + protected character/controls + chat/settings
```

- **Declarations, not code paths.** Each system below is a data table the
  kernel reads. Two games differ only in data.
- **One tick order for every game:** input actions → formulas → `tick` /
  `second` events → AI → physics → combat/projectiles → zone tests →
  quest objective checks → HUD refresh → replication → autosave check.
  Fixed-step simulation (existing 60 Hz accumulator); `dt` is the fixed
  step, `time` is seconds since scene start.
- **Fuel budget.** Expression + instruction evaluation shares a per-tick
  step budget (200k steps, aligned with the existing bytecode VM limit in
  `GAMEVERSE_SCRIPT_SANDBOX.md`). Exhausting fuel pauses game logic for
  that tick; it never hangs the app.
- **Capability gating.** A game declares `capabilities[]`. The validator
  rejects any component, op, or section whose capability was not declared,
  so the kernel only starts services the game asked for and reviewers see
  exactly what a package can do.
- **Legacy systems compile down.** Existing `systems.growGrid` (FarmVerse)
  and `systems.carryQuest` (Egg Heist) declarations, and Parkour's
  rules/checkpoints/object logic, are genre-shaped sugar over these same
  primitives (§11.2). They keep working; new games should declare
  `runtime` directly.

## 3. Capability APIs

| Capability | Game declares | Kernel service (generic) | Ops / hooks unlocked |
|---|---|---|---|
| `variables` | `variables{}` typed state | state store, min/max clamp, save/replicate flags | `set add multiply clamp toggle` |
| `formulas` | `formulas{}` named expressions | per-tick derived values, read as `vars.<name>` | — (read-only) |
| `entities` | `entities[]` + components | entity store, transform, tags, lifecycle | `despawn teleport setComponent` |
| `prefabs` | `prefabs{}` templates | spawn/despawn pool, lifetime | `spawn` |
| `zones` | `zones[]` box/sphere volumes | enter/exit/inside tests (1 Hz inside) | `onEnter onExit whileInside` |
| `physics` | `components.physics` | AABB/capsule/sphere collision, gravity, forces | `applyForce setVelocity` |
| `health` | `player.health/stamina`, `components.health` | damage/heal pipeline, armor, regen, death | `damage heal`, `onDeath` |
| `ai` | `components.ai` | patrol/chase/flee/guard/wander/idle steering | `onSee onLose onAttack` |
| `combat` | `components.combat` | range/cooldown/knockback hit resolution | `onHit` |
| `projectiles` | projectile prefabs | ballistic sim, hit tests, lifetime | `projectile` |
| `inventory` | `economy.items`, `player.inventory`, loot tables | stacks, slots, loot rolls | `give take` |
| `economy` | `economy{currencies,items,shops}` | buy/sell price/stock checks | `buy sell` |
| `quests` | `quests[]` stages/objectives | stage tracking, objective counters | `questStart questAdvance questComplete` |
| `dialogue` | `dialogues[]` node graphs | node/choice presentation, conditions | `dialogue` |
| `vehicles` | `components.vehicle` | enter/exit, seats, drive model | `vehicleEnter vehicleExit` |
| `terrain` | `terrain.heightfield` | sampled heightfield mesh + ground height | — |
| `streaming` | `terrain.streaming` | area cell load/unload (existing area streaming) | — |
| `hud` | `hud.elements[]` | bar/chip/counter/text slots at anchors | `hud` |
| `input` | `inputActions[]` | binds game behaviour to engine buttons | — |
| `animation` | `components.animation` clips | clip playback for entities/NPCs only | `animation` |
| `audio` | sound ids in components/ops | positional playback of package/procedural sounds | `sound` |
| `vfx` | effect ids in components/ops | particle/flash playback at entity/position | `vfx` |
| `multiplayer` | `multiplayer{}` + `components.network` | room state replication, authority checks | — |
| `save` | `save{}` fields/slot/offline | cloud/local slots, autosave, offline credit | `save` |
| `events` | `events[]` | lifecycle/custom event dispatch | `emit`, plus `message score win lose wait if` |

`message`, `score`, `win`, `lose`, `wait`, `if`, and `emit` are core ops,
always available; every other op requires its capability (validator-enforced).

## 4. Schema: `scene.runtime` v1

Top-level keys, in order (all required; empty object/array means "none"):

```jsonc
"runtime": {
  "version": 1,
  "enabled": true,
  "capabilities": ["variables","formulas","entities", /* … §3 … */],
  "variables":  { "<name>": {"type":"number|bool|string","initial":0,
                             "min":0,"max":100,"save":true,"replicate":true} },
  "formulas":   { "<name>": "<expression>" },          // read as vars.<name>
  "player":     { "health":  {"max":100,"initial":100,"regenPerSec":0.5},
                  "stamina": {"max":100,"initial":100,"regenPerSec":15},
                  "inventory": {"slots":24,"items":{"<itemId>":3}},
                  "currencies": {"<currencyId>":40},
                  "tags": ["player"] },
  "entities":   [ {"id":"wolf-1","name":"Forest Wolf","tags":["enemy"],
                   "transform":{"position":[x,y,z],"rotationY":0,"scale":[1,1,1]},
                   "components":{ /* §7 */ }} ],
  "prefabs":    { "<id>": {"name":"…","tags":[],"lifetimeSec":4,
                           "components":{ /* §7 */ }} },
  "zones":      [ {"id":"camp","name":"Camp","tags":["safe"],
                   "shape":{"kind":"sphere","center":[x,y,z],"radius":13}
                          | {"kind":"box","center":[x,y,z],"size":[w,h,d]},
                   "onEnter":[/* instructions */],"onExit":[],
                   "whileInside":[]} ],               // whileInside: 1 Hz
  "terrain":    { "enabled":true,
                  "heightfield":{"kind":"formula","resolution":128,
                                 "size":[w,d],"baseHeight":0,"amplitude":6,
                                 "expr":"<expression over x,z>"},
                  "texture":"grass",
                  "streaming":{"cellSize":32,"loadRadius":262,
                               "unloadRadius":326,"lodDistances":[80,160,262]} },
  "inputActions":[ {"id":"strike","control":"context","trigger":"pressed",
                    "when":"<expression>","label":"Strike","icon":"fist",
                    "do":[/* instructions */]} ],
  "hud":        { "elements":[ {"id":"hp","kind":"bar","label":"Health",
                                "value":"player.health","max":"player.healthMax",
                                "visibleWhen":"<expression>",
                                "anchor":"bottom-left"} ] },
  "quests":     [ {"id":"…","title":"…","autoStart":true,
                   "stages":[{"id":"…",
                              "objective":{"kind":"collect|kill|reach|talk|deliver|survive|custom",
                                           "target":"<itemId|tag|entityId|varName>",
                                           "count":5},
                              "onStart":[],"onComplete":[]}],
                   "rewards":[/* instructions */],"repeatable":false} ],
  "dialogues":  [ {"id":"…","npc":"<entityId>","startNode":"greet",
                   "nodes":[{"id":"greet","speaker":"…","text":"…",
                             "choices":[{"text":"…","when":"<expr>",
                                         "do":[],"next":"<nodeId>"}],
                             "next":"<nodeId>"}]} ],
  "economy":    { "currencies":[{"id":"gold","name":"Gold","initial":60,
                                 "save":true,"serverValidated":true}],
                  "items":[{"id":"herb","name":"Moon Herb","stack":99,
                            "price":15,"sellPrice":8,"tags":["material"],
                            "icon":"herb"}],
                  "shops":[{"id":"general-store","name":"General Store",
                            "currency":"gold",
                            "stock":[{"item":"potion","price":40,"stock":-1},
                                     {"item":"herb","sellPrice":8,"stock":-1}]}] },
  "events":     [ {"id":"…","on":"start|tick|second|playerDeath|zoneEnter|custom|…",
                   "zone":"<zoneId>","name":"<customName>","when":"<expr>",
                   "everySec":5,"once":true,"do":[/* instructions */]} ],
  "multiplayer":{ "enabled":true,"maxPlayers":20,"authority":"server",
                  "replicate":["player.health","vars.score","entity.transform"],
                  "tickRate":20,"interestRadius":120,"proximityVoice":true },
  "save":       { "enabled":true,"slot":"cloud|local|both","version":1,
                  "fields":["vars.day","player.inventory","quest.state"],
                  "autosaveSec":60,
                  "offlineProgress":{"enabled":true,"capSec":28800,
                                     "formula":"min(40, floor(offlineSec/3600)*4)"} }
}
```

Notes:

- `stock:-1` = unlimited. A stock entry with only `sellPrice` is
  sell-to-shop only; only `price` is buy-from-shop only.
- Runtime `player` declares state only: health, stamina, inventory,
  currencies, and tags. Games cannot scale or override protected
  Boy/Girl walk/sprint/jump, animation, model, rig, controller, or
  camera. Encumbrance/carry effects must be expressed as game state
  (for example stamina/hunger drain) or through a separately approved
  generic system such as `carryQuest`, never as a player movement
  override.
- `multiplayer.maxPlayers` is fully developer-chosen, 1–50, never
  hardcoded by the app.
- IDs (`variables`, items, currencies) used in expression paths must match
  `[A-Za-z0-9_]+`; entity/quest/dialogue/shop/zone/prefab ids may also use
  `-` because they are referenced inside `entity(…)`, `quest(…)` or as
  plain string fields, never as dotted path segments.

## 5. Expressions

Safe arithmetic only — no eval, no assignment, no property access beyond
the allowlisted paths, no string operations except `==`/`!=` comparison.

- Operators: `+ - * / %`, unary `-`/`!`, comparisons `== != < <= > >=`,
  logic `&& ||`, ternary `cond ? a : b`, parentheses.
- Functions: `min max clamp abs floor ceil round sqrt pow` — nothing else.
- Paths:

  | Path | Meaning |
  |---|---|
  | `vars.<name>` | declared variable, or formula result (read-only) |
  | `player.health` / `player.healthMax` | current / max health |
  | `player.stamina` / `player.staminaMax` | current / max stamina |
  | `player.x` `player.y` `player.z` `player.speed` | position / speed (read-only) |
  | `player.alive` `player.inVehicle` | 1/0 flags |
  | `player.items.<itemId>` | inventory count (0 if none) |
  | `player.currencies.<currencyId>` | balance |
  | `entity(<id>).health` `.healthMax` `.x` `.y` `.z` `.speed` `.alive` | entity state |
  | `entity(<id>).distance` | metres from player |
  | `entity(self).*` | the entity whose hook is running |
  | `quest(<id>).active` `.done` `.stage` | quest state |
  | `input.joystick.x` `.y` `.magnitude` | joystick axis (−1..1) |
  | `input.camera.dx` `.dy` | camera drag delta |
  | `input.<control>.held` | 1 while that engine button is held |
  | `time` / `dt` | seconds since scene start / fixed step |
  | `x` `z` | only inside `terrain.heightfield.expr` |
  | `offlineSec` | only inside `save.offlineProgress.formula` |

- Any string field documented as expression-or-number accepts either a JSON
  number or an expression string. `label`/`text`/`message` strings may embed
  `{path}` templates, e.g. `"Lap {vars.lap}/{vars.totalLaps}"`.
- Division by zero yields 0; `sqrt` of a negative yields 0. Results are
  finite-checked; NaN/Infinity from a formula is treated as 0 and logged.
- Caps: ≤512 chars, nesting depth ≤16 (§12).

## 6. Instructions

An instruction is `{"op": "...", ...fields}`. Every instruction may carry
`"when": "<expression>"` as a guard. Instruction lists appear in input
actions (`do`), zones, events, component hooks, quest stages/rewards, and
dialogue choices. Targets are `"player"`, `"self"` (hook owner), an entity
id, or `"nearest:<tag>"` (closest live entity with that tag, within the
game's combat/AI ranges). `set`-family targets are paths:
`vars.<name>`, `player.health`, `player.stamina`,
`player.currencies.<id>`, `entity(<id>).health`.

| Op | Fields | Semantics |
|---|---|---|
| `set` | `target`, `value` | assign path |
| `add` | `target`, `value` | numeric add (clamped to declared min/max) |
| `multiply` | `target`, `value` | numeric multiply |
| `clamp` | `target`, `min`, `max` | clamp path into range |
| `toggle` | `target` | flip bool / 0↔1 |
| `if` | `when`, `then[]`, `else[]?` | conditional block |
| `emit` | `event`, `data?` | fire custom event (handlers: `events[]` with `on:"custom"`) |
| `message` | `text`, `durationSec?` | toast, `{path}` templates allowed |
| `sound` | `id`, `volume?`, `at?` (`player`/entity id/`self`) | positional sound |
| `vfx` | `id`, `at?`, `durationSec?` | effect at player/entity |
| `spawn` | `prefab`, `at` (`[x,y,z]`/`player`/entity id), `count?`, `id?` | instantiate prefab (count may be expression) |
| `despawn` | `target` | remove entity |
| `teleport` | `target`, `to` (`[x,y,z]`/entity id) | move instantly (bounds-checked) |
| `damage` | `target`, `amount` | through armor/invulnerability pipeline |
| `heal` | `target`, `amount` | capped at max health |
| `give` / `take` | `item`, `count` | inventory add/remove (stack/slot checked) |
| `buy` / `sell` | `shop`, `item`, `count` | price/stock/balance checked atomically |
| `questStart` / `questAdvance` / `questComplete` | `quest` | quest state transitions (rewards on complete) |
| `dialogue` | `id` | open dialogue graph |
| `vehicleEnter` | `vehicle` (entity id) | seat player if within `enterRadius` |
| `vehicleExit` | — | leave current vehicle |
| `projectile` | `prefab`, `from`, `direction` (`aim`/`facing`/`[x,y,z]`), `speed`, `damage?` | fire projectile prefab |
| `applyForce` | `target`, `force:[x,y,z]` | physics impulse |
| `setVelocity` | `target`, `velocity:[x,y,z]` | set physics velocity |
| `setComponent` | `target`, `component`, `field`, `value` | mutate one declared component field |
| `animation` | `target`, `clip`, `loop?` | play entity clip (never the protected character) |
| `hud` | `element`, `visible` | show/hide a declared HUD element |
| `save` | — | write save slot now |
| `win` / `lose` | `message?` | end run with result (score reported) |
| `score` | `amount` | add to run score (`vars.score` mirror if declared) |
| `wait` | `seconds`, `then[]` | schedule continuation (capped, §12) |

## 7. Entities and components

Entities are the only runtime objects. Scene `objects[]` remain static
geometry; an entity may bind to one via `render.objectId` to give it
behaviour, or declare its own primitive render. Prefabs are entity
templates for `spawn`/`projectile`.

| Component | Fields | Notes |
|---|---|---|
| `render` | `objectId?` \| `type,color,texture?`, `visible?` | existing object vocabulary (box/sphere/cylinder/cone/tree/rock/npc/station/…) |
| `physics` | `body:static\|dynamic\|kinematic`, `shape:box\|sphere\|capsule\|cylinder`, `size:[x,y,z]`, `mass`, `gravityScale`, `solid`, `trigger`, `friction`, `restitution` | §8 |
| `health` | `max`, `initial`, `regenPerSec`, `armor`, `invulnerable`, `onDeath[]` | armor = flat reduction per hit |
| `ai` | `behavior:patrol\|chase\|flee\|guard\|wander\|idle`, `speed`, `visionRange`, `attackRange`, `leashRange`, `patrolPoints:[[x,z]…]`, `targetTags[]`, `onSee[]`, `onLose[]`, `onAttack[]` | §9 |
| `combat` | `damage`, `range`, `cooldownSec`, `knockback`, `team`, `projectile?` (prefab id), `onHit[]` | friendly-fire = same `team` |
| `inventory` | `slots`, `items{}`, `lootTable:[{item,chance,min,max}]` | loot rolled on death |
| `economy` | `shopId` \| `currency,price,sellPrice` | vendor link or priced entity |
| `vehicle` | `seats`, `maxSpeed`, `acceleration`, `brake`, `turnRate`, `enterRadius`, `grip` | §9 |
| `animation` | `clips:{name:clipId}`, `default` | entities/NPCs only, never Boy/Girl |
| `audio` | `ambient` (sound id), `volume`, `onEvent:{hit,death,talk,…:soundId}` | |
| `vfx` | `ambient` (effect id), `onEvent:{hit,death,heal,…:effectId}` | |
| `network` | `replicate`, `authority:server\|owner\|local`, `sync:[transform,health,animation,vehicle]`, `interestRadius` | §10 |
| `save` | `persist`, `fields:[transform,health]` | per-entity persistence |

## 8. Physics and collision

- Existing engine physics stays: fixed 60 Hz accumulator, AABB collision
  against platforms/solid objects, spatial-hash broadphase, protected
  character controller. Runtime entities join the same world: `static`
  bodies are colliders, `dynamic` bodies integrate gravity/forces and
  collide, `kinematic` bodies (NPCs, AI movers) collide but are moved by
  AI/vehicle steering, `trigger` bodies report overlap without blocking.
- Shapes are approximations (box/sphere/capsule/cylinder) sized by `size`;
  there is no mesh-accurate collision and no ragdoll.
- `applyForce`/`setVelocity` act on dynamic bodies and on the player only
  as knockback-style impulses through the character controller (the game
  cannot set the character's velocity directly or fly the character).
- Terrain heightfield (§9) contributes ground height; platforms/objects
  still collide exactly as today. Everything solid is hard: the player
  never enters objects or walls.
- Determinism: same declarations + same inputs + same seed ⇒ same result
  on the simulating authority; clients interpolate replicated transforms.

## 9. Game systems (all declaration-driven)

**Animation.** Entities declare named clips; the kernel plays
idle/move/attack/death clips from AI/combat state and `animation` ops.
Clip ids resolve to package assets or the procedural clip bank. The
protected Boy/Girl clips (idle/walk/run/jump/sit/lie/crawl, fingers
relaxed) are engine-owned and unreachable from declarations.

**AI.** Steering behaviours only: `patrol` walks `patrolPoints`, `chase`
pursues the nearest `targetTags` entity/player inside `visionRange` until
`leashRange`, `guard` holds position and attacks in range, `flee` runs
from the target, `wander` roams near spawn, `idle` stands. Attacks fire
`onAttack` + `combat` resolution on `cooldownSec`. There is **no navmesh**;
AI steers around solid AABBs with simple avoidance and can get stuck on
complex geometry — level design must keep AI areas open (honest limit).

**Combat / projectiles / health.** Melee = `combat` range+cooldown checks
or explicit `damage` ops from input actions (fighting fixture). Ranged =
`projectile` op spawning a prefab with `physics`+`combat`; the kernel
integrates it, tests hits against entities/player/platforms, applies
`damage` (op override or prefab combat value), knockback, `onHit`, VFX,
then despawns on hit or `lifetimeSec`. Damage pipeline: invulnerable? →
armor flat reduction → health subtract → death (`onDeath`, loot roll,
quest kill credit by tag). Player death fires `playerDeath`; what happens
next (lose, respawn, gold penalty) is the game's declaration, not the
app's. Health/stamina regen and drain are formulas + `second` events
(survival fixture), so hunger/thirst/cold are game concepts, not engine
features.

**Inventory / economy.** Items, stacks, slots, currencies, and shops are
declared; `give/take/buy/sell` are atomic and checked (balance, stock,
stack, slots). Crafting is just `if` + `take` + `give` in an input action
(survival bandage). Per-game currencies are game state; their relationship
to GV Coin stays exactly as today — developer-set rate, no conversion
back, no minting (§12).

**Quests / dialogue.** Quest stages advance by objective counters
(`collect` item count, `kill` tag count, `reach` zone, `talk` entity,
`deliver`, `survive`, `custom` variable) or explicit `questAdvance`.
Dialogue is a node graph: speaker/text, choices gated by `when`, each
choice may run instructions and jump to `next`. Presentation (panel,
portrait) is engine UI; content and branching are the game's.

**Vehicles.** `vehicle` component + `vehicleEnter/Exit`. While seated,
the engine's joystick drives the declared drive model
(acceleration/brake/turnRate/grip/maxSpeed); the game reads
`input.joystick.*` and `entity(car).speed` for HUD/formulas and adds
nitro/handbrake/headlights as input actions (racing fixture). Camera
remains engine-controlled follow; the game cannot move it. AI vehicles
use `ai.patrol` waypoints with the same drive model. This is an arcade
model, not a tire simulation.

**Terrain / streaming.** Heightfield is sampled from the declared formula
over `x,z` (or a future grid kind) at `resolution`, textured, and merged
into the existing 32 m area-streaming cells (`docs/AREA_STREAMING.md`):
GPU buffers only inside `loadRadius`, unload beyond `unloadRadius`
(hysteresis), near area first, quality never lowered to gain speed.
`streaming` numbers are requests clamped to device quality profile
(Low/High/Ultra player choice, never auto-downgraded).

**HUD / input (engine buttons).** HUD elements are `text|bar|chip|counter`
at nine anchors with expression `value`/`max`/`visibleWhen`. Top-left
(chat) and top-right (settings) corners stay reserved; HUD anchors offset
around them and can never cover chat/settings. Input actions bind to the
existing engine controls only:

| `control` | Engine behaviour (always runs) | Game may add |
|---|---|---|
| `context` | contextual action button, game-declared `label`/`icon` | the action itself; first matching `when` wins, in declaration order |
| `jump` | jump (jump pose airborne) | extra `do[]` (e.g. jump-attack stamina cost) |
| `sit` / `lie` | sit / lie poses | extra `do[]` (block stance, reload, rest, potion) |
| `run` | click toggles continuous auto-run (existing stop rules) | `held` drains/effects |
| `joystick` | movement (left half-screen, floating) | `axis` reads for steering/aim |
| `camera` | drag look, settings zoom/sensitivity | `axis` reads (aim steady) |

Triggers: `pressed`, `released`, `held` (every tick while held; use `dt`
in formulas), `axis` (joystick/camera only). A `when` guard gates only
the game's `do[]`, never the engine behaviour. Button position/size/icon
style, drag/resize in Settings > Controls, and the reference icons remain
platform-owned; the game supplies only the context button's label/icon id.

**Audio / VFX.** Sound/effect ids resolve to validated package assets
(wav/mp3/ogg) or the procedural bank. `sound`/`vfx` ops and component
`ambient`/`onEvent` hooks are the only triggers; volume/position are
engine-mixed with distance attenuation. No game code touches audio
devices.

## 10. Multiplayer state and authority

- `multiplayer{enabled,maxPlayers,authority,replicate,tickRate,
  interestRadius,proximityVoice}` declares the room contract. Lobby size
  is the developer's choice (1–50); Play with Friend / Private toggle,
  room text chat, and proximity voice (lobby only) are platform systems
  the game opts into, not re-implements.
- `replicate[]` lists state paths (`player.health`, `vars.*`,
  `entity.transform/health/animation/vehicle`). Per-entity
  `network{authority,sync,interestRadius}` refines it: `server` = Room DO
  simulates/validates, `owner` = owning client simulates, server checks
  speed/teleport bounds and issues corrections (existing anti-cheat),
  `local` = never leaves the device.
- Authority honesty: state is server-authoritative **only where the
  backend actually validates/replicates it** (room movement, replicated
  paths the DO checks, `serverValidated` currency mutations through the
  ledger). Everything else is client runtime state — fine for score/HUD,
  worthless as money (§12). A 50-player room remains a target, not a
  proven result, until load-tested on devices.

## 11. Save

`save{enabled,slot,version,fields,autosaveSec,offlineProgress}` declares
what persists: variable paths, `player.health/inventory/currencies`,
`entity.transform/health`, `quest.state`. Cloud slot uses the existing
cloud-save path; `save` op and `autosaveSec` trigger writes; lifecycle
pause (visibility/pagehide) always flushes. Offline progress is a capped
formula over `offlineSec` credited on load (survival/RPG fixtures) —
the credit *meaning* (caps, exp) is the game's. Save `version` gates
migration: unknown newer versions are preserved, never wiped.

## 12. Security, caps, protected character and controls

Publish-time validation (backend) plus runtime enforcement:

- **Allowlists only:** capabilities, components, ops, expression
  functions/paths, controls, triggers, HUD kinds/anchors, event names,
  object/texture vocabulary. Unknown anything = publish rejected.
- **Cross-reference checks:** every prefab/item/shop/quest/dialogue/
  entity/HUD/zone id referenced must exist; `vars.*` must be declared;
  shop stock must be declared items; dialogue `next` must resolve.
- **Caps (initial):** declared entities ≤1024, live spawned ≤512,
  prefabs ≤128, zones ≤256, variables ≤256, formulas ≤128, expression
  ≤512 chars / depth ≤16, instructions per list ≤256, fuel 200k
  steps/tick, spawns ≤32/sec, live projectiles ≤256, HUD elements ≤32,
  input actions ≤32, quests ≤128 (stages ≤32), dialogue nodes ≤256,
  items ≤512, shops ≤64, message text ≤280 chars, `wait` ≤3600 s with
  ≤128 pending, terrain resolution ≤256, `maxPlayers` 1–50.
- **Protected, unreachable from declarations:** Boy/Girl models, rigs,
  animation clips; base movement speeds/jump; camera behaviour/zoom;
  button layout/icons/settings; chat; account/economy APIs. Any
  declaration attempting them (unknown fields included) is rejected, as
  protected character/control fields already are today.
- **Economy boundary:** runtime currencies/items are per-game state.
  Client runtime state is **not** GV Coin and cannot mint it. A currency
  marked `serverValidated` may only change through backend ledger
  endpoints that re-check the declared price/rate; unvalidated balances
  are display/save data only. Real-money purchases/payouts remain
  disabled until owner approval + verified provider, as today.
- **Package integrity:** existing SHA-256 package verification, malware/
  abnormal scan on logic, and auditor flow apply unchanged; runtime
  declarations are data, scanned by the same allowlist validator.

## 13. How the existing games fit

No existing game changes. These mappings show the current genre-shaped
declarations are already runtime-shaped, so a future migration is a
compile-down, not a rewrite.

### FarmVerse — `systems.growGrid` + `scene.interactions`

| Today (declared in package) | Runtime v1 equivalent |
|---|---|
| `growGrid.cells` (600 plots, parcel/localId/locked/price/group) | plot entities (`render`+`save`+`economy`) grouped by parcel `zones[]`; unlock = `buy`-style instruction with group price |
| `growGrid.itemKinds` (28 crops: inputPrice/sellPrice/growthSec/yield) | `economy.items[]` + growth `formulas` (`ready = plantedAt + growthSec`) + `second` event |
| `growGrid.stations` (STORE / SELL STORE / DECOR) | `economy.shops[]` + station entities with `economy.shopId` |
| `currencyName/startingCoins` (Farm Coins) | `economy.currencies[]` + `player.currencies` |
| `interactions.focus` + interactables states (locked/empty/prepared/ready/…) | `inputActions` on `context` with `when` per state, game-declared icon/label — the app still has no selection/focus concept of its own |
| `growGrid.multiplayer` (6 players, parcels) | `multiplayer{maxPlayers:6}` + parcel zones + replicated plot state |
| decor bag/place/remove/destroy 50% | `inventory` + `give/take` + sell-back price formula |

Caveat unchanged: farm economy is partly save-based today; marking Farm
Coins `serverValidated` only becomes true when every mutation goes
through backend ledger endpoints.

### Parkour Adventure — rules / stages / checkpoints / object logic

| Today | Runtime v1 equivalent |
|---|---|
| `rules.winCondition:"finish"`, `finish` box | finish `zone` → `onEnter:[win]` (or `events` zoneEnter) |
| `checkpoints[]` + `stages[]` (10 stages) | checkpoint zones → `set vars.checkpoint`, stage = `vars.stage` + HUD chip; fall respawn = `teleport` to checkpoint |
| coin objects `logic.onTouch:"collect", amount:10` | coin entities/prefab, trigger physics, `onEnter`/touch → `score` + `despawn` (score only, not wallet — unchanged) |
| timed/crumbling platforms (`cycle`, `crumble`) | `formulas` over `time` + `setComponent` solid/visible toggling, ghost-frame render state |
| hammer/spike/spring/ladder objects | `combat`+`applyForce` (knockback), `damage` zone, `applyForce` up, climb stays engine movement |
| Adventure Coin rate | `economy.currencies[]` declaration; in-scene coins remain score |

### Egg Heist — `systems.carryQuest`

| Today | Runtime v1 equivalent |
|---|---|
| `zones[]` (meadow/crystal/volcano/void, unlockCost, agentSpeed/Count, variantWeights) | `zones[]` + unlock `buy` + per-zone `spawn` of agent prefabs + weighted variant formula |
| `sources[]` (nests) / `agents[]` (guards, patrol, vision, catchR) | nest entities (`give` on context) / guard entities (`ai.chase`, patrolPoints, visionRange, attackRange=catchR, `onAttack` = caught → return egg) |
| `variants[]` (speedPenalty, transformSec, sellValue, yieldRate) | `economy.items[]` + `carryQuest` speed-penalty declaration + `wait` transform timer + yield `second` event |
| `safeZone` hub | safe `zone` (`onEnter` secures egg, guards leash out) |
| stations (hatchery/sell/upgrades/rebirth) + `upgrades[]` cost growth + `reset` | `economy.shops[]` + cost formulas (`baseCost * pow(growth, level)`) + rebirth multiplier variable |
| `labels`/`messages` | HUD elements + `message` ops with `{path}` templates |
| `legacySaveKey/legacyStateKeys` | `save.fields` with the same legacy key mapping preserved |

## 14. Fixture proof

Five synthetic scenes in `games/runtime-fixtures/` — valid scene format
3d v4 (spawn/platforms/objects/bounds/rules) plus `runtime`. They are
**declaration proof, not published games**: no manifest, not in the
catalog, not phone-tested. Each declares its genre's rules, formulas,
entities, AI, combat, health, inventory, economy, quests, HUD, input,
audio, VFX, multiplayer, and save — plus dialogue/vehicles/terrain/
projectiles where the genre needs them — with zero app changes.

| Fixture | Objects | Entities | Prefabs | Zones | Input | HUD | Quests | Dialogue nodes | Items/Shops | Events | Instructions | Players |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `open-world-survival.scene.json` | 43 | 13 | 2 | 4 | 8 | 10 | 2 | 0 | 5/1 | 4 | 98 | 20 |
| `fighting-arena.scene.json` | 18 | 2 | 0 | 2 | 7 | 8 | 1 | 3 | 2/1 | 7 | 74 | 2 |
| `shooting-waves.scene.json` | 26 | 3 | 4 | 4 | 5 | 8 | 1 | 0 | 4/1 | 4 | 54 | 10 |
| `vehicle-racing.scene.json` | 75 | 3 | 0 | 8 | 7 | 7 | 1 | 0 | 2/1 | 4 | 77 | 12 |
| `quest-dialogue-rpg.scene.json` | 38 | 8 | 1 | 4 | 6 | 7 | 2 | 9 | 4/1 | 3 | 94 | 20 |

System coverage by declared capability (✓ = declared and exercised):

| System | Survival | Fighting | Shooting | Racing | RPG |
|---|:-:|:-:|:-:|:-:|:-:|
| variables + formulas | ✓ | ✓ | ✓ | ✓ | ✓ |
| entities + prefabs | ✓ | ✓ | ✓ | ✓ | ✓ |
| zones | ✓ | ✓ | ✓ | ✓ | ✓ |
| physics/collision | ✓ | ✓ | ✓ | ✓ | ✓ |
| health/stamina | ✓ | ✓ | ✓ | ✓ | ✓ |
| AI | ✓ | ✓ | ✓ | ✓ | ✓ |
| combat | ✓ | ✓ | ✓ | — | ✓ |
| projectiles | ✓ | — | ✓ | — | — |
| inventory + economy/shops | ✓ | ✓ | ✓ | ✓ | ✓ |
| quests | ✓ | ✓ | ✓ | ✓ | ✓ |
| dialogue | — | ✓ | — | — | ✓ |
| vehicles | — | — | — | ✓ | — |
| terrain heightfield | ✓ | — | ✓ | ✓ | ✓ |
| area streaming | ✓ | ✓ | ✓ | ✓ | ✓ |
| HUD + input actions | ✓ | ✓ | ✓ | ✓ | ✓ |
| animation (entities) | ✓ | ✓ | ✓ | ✓ | ✓ |
| audio + VFX | ✓ | ✓ | ✓ | ✓ | ✓ |
| multiplayer + authority | ✓ | ✓ | ✓ | ✓ | ✓ |
| save (+offline where apt) | ✓ | ✓ | ✓ | ✓ | ✓ |
| events | ✓ | ✓ | ✓ | ✓ | ✓ |

Genre rules actually declared (examples, all in-package): survival
hunger/thirst drain + starvation/cold damage + day/night cycle + crafting
+ encumbrance stamina/hunger drain; fighting rounds/combo/stun/finisher/block/
timeout decision; shooting ammo/reload/waves/armor scaling; racing
checkpoints/laps/best-lap/nitro/crash damage/prize multiplier; RPG
level/exp curve (`pow`), quest chain gating dialogue choices, shop
buy/sell, death gold penalty.

**Validation performed** (throwaway checker, not committed): JSON parse;
scene 3d v4 required keys; runtime key set/order; capability allowlist and
capability-vs-usage (components and ops); op vocabulary + required fields;
expression function/path allowlists with declared-variable/item/currency/
entity/quest cross-checks; prefab/item/shop/quest/dialogue/HUD/zone
reference integrity; control/trigger/HUD-kind/anchor/event enums;
`maxPlayers` 1–50. Result: **PASS, 0 errors** across 5 files,
397 instructions, all **36/36 ops**, all 13 component types, all 7
controls, all 4 triggers, and all 4 HUD kinds exercised at least once.

## 15. Honest limits

- **Not native arbitrary code.** Runtime v1 is a formula + instruction
  sandbox. It cannot express arbitrary algorithms, custom rendering,
  custom physics, or new input devices. Heavier logic uses the existing
  bridge: Studio C/C++20 safe subset compiled to sandboxed bytecode
  (200k steps, depth 32, capability API only — `docs/C_LANGUAGE_AND_SECURITY.md`,
  `docs/GAMEVERSE_SCRIPT_SANDBOX.md`). The bridge maps `gv.h` calls onto
  these same services (`gv_damage`→`damage`, `gv_message`→`message`,
  `gv_teleport`→`teleport`, `gv_score`→`score`, `gv_on_collect`→event),
  and bytecode may read/write declared `vars.*`; it gains no new powers
  over protected character/controls/economy. Full ISO C++→WASM/native
  remains future work, as today.
- **Server authority is opt-in per path**, only where the backend
  validates/replicates (§10). Client runtime state is not GV economy
  (§12). Declaring `authority:"server"` does not by itself make a system
  cheat-proof; the DO must implement the checks.
- **AI has no navmesh** (steering + avoidance only); **vehicles are an
  arcade model**; **terrain collision is sampled height**, not exact
  mesh; **animation clips/audio/VFX ids need real package assets** or
  procedural-bank entries — fixtures name ids that do not exist yet.
- **Renderer vocabulary is unchanged**: entities render as existing
  object types/textures or bound scene objects. Custom models/textures
  follow the existing external-asset validation path; image textures/PBR
  maps are still not in the shipped renderer.
- **Implemented locally, not phone-proven.** Backend validator, app
  expression/instruction interpreter, entity/component services,
  HUD/input binding, declared-path replication, and Studio preservation
  exist in the local tree. Upload order is backend/Studio first, then
  the `generic-runtime` APK, then game package publishes. Fixtures must
  not be described as published/playable games until packaged,
  published, and tested on device.

## 16. References

- `docs/GAMEVERSE_RUNTIME_ARCHITECTURE.md` — shipped runtime, scene v4
- `docs/AREA_STREAMING.md` — 32 m cells, load/unload radii
- `docs/GAMEVERSE_SCRIPT_SANDBOX.md`, `docs/C_LANGUAGE_AND_SECURITY.md` —
  bytecode VM, `gv.h`, malware scan
- `docs/GAMEVERSE_MULTIPLAYER_ARCHITECTURE.md` — Room DO authority, voice
- `games/farmverse/scene.json` (`systems.growGrid`, `interactions`),
  `games/parkour-adventure/scene.json` (rules/stages/checkpoints),
  `games/egg-heist/scene.json` (`systems.carryQuest`) — §13 sources
- `games/runtime-fixtures/*.scene.json` — §14 proof fixtures
