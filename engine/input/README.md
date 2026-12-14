# engine/input

Status: **implemented (Phase 2 core)** — source in `src/index.ts`, unit tests in `test/` where applicable. Run from repo root: `node --test engine/input/test/*.test.ts` (renderer has no Node test; it needs a WebGL2 context).

Implemented: `InputState`: keyboard/pointer state with edge detection, movement axes + jump/run/crouch intents, injectable DOM-like event source (attach/detach), touch joystick vector math (deadzone, clamping).

Pending: Gamepad support, rebinding UI, native Android touch integration.
