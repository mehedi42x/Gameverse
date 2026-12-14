# GameVerse

**YOUR WORLD. YOUR GAMES.**

GameVerse is a user-generated gaming platform: create and publish games from the
website's Developer Portal, play them in the GameVerse Android app. Games are
**not** playable on the website by design.

- One account for playing and developing (developer access is a permission, not a second account)
- Exactly two protected default characters — **Boy** and **Girl** — with platform-controlled
  movement, rig, physics and animation that developers cannot replace
- Server-authoritative multiplayer (target: 50 players/room, subject to load tests)
- Proximity-only voice, room text chat, no video
- TypeScript-first; Cloudflare Pages + Workers + Durable Objects + D1 + R2 + Queues + Realtime SFU

## Status

Phase 1 (foundation) is in progress. See [TASKS.md](TASKS.md) for the honest,
phase-by-phase checklist — unchecked items are not implemented yet — and
[docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).

## Repository layout

| Path | What |
| --- | --- |
| `apps/website` | React + Vite website & developer portal (no gameplay) |
| `apps/android` | Capacitor Android app (Phase 5) |
| `apps/developer-studio`, `apps/admin` | Editor / admin (Phases 3, 8) |
| `engine/*` | Custom GameVerse engine modules (Phase 2) |
| `packages/shared-types` | Shared types + validation used by web, API, engine |
| `packages/game-sdk`, `game-runtime`, `game-package`, `asset-manager`, `ui-components` | SDK & runtime (Phases 3–5) |
| `backend/api-worker` | Cloudflare Worker API (auth, profile, games) |
| `backend/*` | Multiplayer, voice, upload, queue consumers (Phases 4, 6, 7) |
| `database/migrations` | D1 SQL migrations |
| `docs/` | Architecture, API, security, deployment |

## Develop

```bash
npm install
npm test            # unit tests (shared-types + api-worker)
npm run typecheck
npm run dev:website # website on Vite dev server
npm run build:website
```

API locally (needs Wrangler + a D1 database id in `backend/api-worker/wrangler.toml`):

```bash
cd backend/api-worker
npx wrangler d1 migrations apply gameverse --local
npx wrangler dev
```

## Docs

- [Architecture](docs/architecture.md) · [API reference](docs/api-reference.md)
- [Security](docs/security.md) · [Deployment](docs/deployment.md)
- [Known limitations](docs/KNOWN_LIMITATIONS.md)
