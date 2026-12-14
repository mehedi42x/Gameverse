# apps/developer-studio

Status: **Phase 3 editor/logic core implemented and tested.** The visual
editor UI is not built yet — see Pending.

## Implemented

- `src/editor.ts` — editor state core:
  - Scene hierarchy: add/remove/rename/duplicate/reparent (with cycle
    prevention) on top of the engine scene graph; selection.
  - Transform editing (move/rotate/scale) with grid snapping and bounds
    validation.
  - Undo/redo history (snapshot-based, capped at 100 steps).
  - Object inspector: only approved properties are editable; protected
    character properties (model, rig, skeleton, animation, speed,
    controller, ...) and unknown properties are rejected.
  - Asset browser model: approved asset kinds/extensions, size limit,
    protected-path and unsafe-path rejection, kind/text filtering.
  - Lighting settings and game settings with validated limits
    (maxPlayers capped at the 50-player room maximum).
  - Project serialize/deserialize (JSON) using engine scene serialization,
    with full re-validation on load — including protected object kinds or
    properties smuggled into scene data. Round-trip tested.
- `src/logic.ts` — logic editor model:
  - Triggers, missions/quests with objectives, checkpoints, rewards, and
    NPC/enemy behaviour configs as validated data structures, with
    reference checking against scene objects, rewards, checkpoints and
    missions.
  - `registerLogic()` compiles triggers to live Game SDK calls;
    `generateLogicScript()` emits an equivalent `game.*` script that passes
    the SDK script validator.

## Pending

- Visual 3D viewport UI, drag gizmos, terrain sculpting, and the rest of
  the browser editor interface; wiring into the website Developer Portal.
- Timer-trigger scheduling, mission state, and NPC behaviour execution
  (runtime, Phase 5) — timer triggers are validated/stored and reported as
  skipped by `registerLogic`, not silently run.
- Real sandbox isolation for developer scripts (Worker/iframe in the
  Phase 5 client runtime; see `packages/game-sdk/README.md`).
- Saving projects to the backend / publishing flow (Phase 4).

## Commands

```bash
node --test apps/developer-studio/test/*.test.ts
./node_modules/.bin/tsc -p apps/developer-studio/tsconfig.json
```
