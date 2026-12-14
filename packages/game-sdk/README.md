# packages/game-sdk

Status: **Phase 3 core implemented and tested** (see `test/`).

## Implemented

- `src/index.ts` — capability-based Game SDK for developer scripts:
  - Typed API: `spawnObject`, `moveObject`, `onTrigger`, `giveReward`,
    `setCheckpoint`, `showMessage`, `playSound`. Every call checks the
    granted-permissions set (from the game package manifest) and validates
    its arguments before forwarding to a host callback supplied by the
    runtime.
  - Protected operations (`setCharacterModel`, `setCharacterRig`,
    `setCharacterSpeed`, `setCharacterAnimation`, `setMovementController`,
    `modifyAuth`, `overrideServerAuthority`) always throw
    `ProtectedOperationError`. No permission unlocks them, and granting a
    protected/unknown permission is rejected at construction.
  - `scriptFacade()` — the frozen object handed to scripts; runtime-only
    methods (e.g. trigger dispatch) are not reachable from it.
  - `validateScript()` — conservative static filter rejecting
    eval/Function/fetch/XMLHttpRequest/WebSocket/import/require/process/
    globalThis/window/document/localStorage/constructor/__proto__/prototype/
    timers, protected platform paths, empty and >32 KiB scripts.
  - `ScriptRunner` interface plus `InProcessScriptRunner` with an SDK-call
    step budget and an async time budget, for trusted local preview/tests.

## Pending / honest limitations

- **The validator is not a security boundary.** Text filters can be evaded.
  Real isolation requires the Phase 5 Android runtime to execute developer
  scripts in a dedicated Worker / sandboxed iframe (no DOM, no network, no
  platform objects) that the host can terminate when the time budget is
  exceeded. `InProcessScriptRunner` must not run untrusted scripts in
  production and cannot preempt a synchronous infinite loop.
- Host callbacks are not yet wired to the engine/server (Phase 5 runtime);
  without a host, calls are validated and permission-checked only.
- Mission state, timers/scheduling, and NPC behaviour execution belong to
  the runtime; the SDK surface for them is messages/rewards for now.

## Commands

```bash
node --test packages/game-sdk/test/*.test.ts
./node_modules/.bin/tsc -p packages/game-sdk/tsconfig.json
```
