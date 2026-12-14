# GameVerse Architecture

## Products
- **Website** (`apps/website`, React + Vite, Cloudflare Pages): account, developer
  portal, publishing, download portal. **No gameplay in the browser.**
- **Android app** (`apps/android`, Capacitor + WebGL runtime, Phase 5): discovery,
  download, launch, multiplayer, social. The only place games run.
- Both share one backend, one account system, one game library.

## Backend (Cloudflare)
- **Workers** (`backend/api-worker`): REST API, auth, authorization, rate limiting.
- **Durable Objects** (Phase 6): one object per multiplayer room; WebSocket
  hibernation; server-authoritative movement validation; chat; voice discovery.
- **D1**: relational data (see `database/migrations/`). No binary assets.
- **R2** (Phase 4): immutable versioned game packages, thumbnails, assets.
- **Queues** (Phase 4): async package validation/processing.
- **Realtime SFU** (Phase 7): audio-only proximity voice. The SFU app secret
  stays in a Worker secret, never in clients.

## Engine (Phase 2)
TypeScript, WebGL2 first (WebGPU later), ECS, scene graph, camera, input,
Rapier physics, animation state machine, audio, asset manager, sandboxed
scripting SDK, networking SDK. Module boundaries under `engine/*`.

## Protected character system
Exactly two default characters (Boy, Girl) with a shared rig. Movement,
animation, physics and controller are platform-owned. Developer packages are
validated against protected paths (`packages/shared-types`:
`PROTECTED_PACKAGE_PATHS`, `validateManifest`) and the SDK exposes only
capability-based APIs — never character internals.

## Trust boundaries
- Clients send inputs; the room Durable Object validates movement
  (`validateMovement`: speed limits, teleport detection, state checks).
- Identity is derived from the verified session, never client-supplied ids.
- Developer scripts never run in a privileged Worker; they run in the client
  sandbox with capability limits (Phase 3).
