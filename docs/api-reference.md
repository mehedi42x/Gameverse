# GameVerse API Reference (Phase 1)

Base URL: API Worker origin. Responses are JSON: `{ ok: true, ... }` or
`{ ok: false, error: string }`. Auth: `gv_session` HttpOnly cookie (website)
or `Authorization: Bearer <token>` (Android). Identity comes from the session.

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/health` | – | Service health |
| POST | `/api/auth/register` | – | `{email, username, password}` → creates account + session |
| POST | `/api/auth/login` | – | `{email, password}` → session (rate-limited) |
| POST | `/api/auth/logout` | session | Revokes the session |
| GET | `/api/me` | session | Current user profile |
| POST | `/api/me/developer` | session | Enable developer permission on this account |
| POST | `/api/me/character` | session | `{characterType: "boy" \| "girl"}` |
| GET | `/api/games` | – | Published games only (discovery) |
| POST | `/api/games` | developer | Create draft game `{title, description, category, maxPlayers?}` |
| GET | `/api/developer/games` | session | Own games (all statuses) |

Planned modules (later phases): uploads/publishing/versions, analytics,
multiplayer room tickets, voice signaling, friends, moderation, notifications,
admin. They will be documented here as they land — not before.
