# backend/voice-service — Phase 7 core

Proximity voice + room chat safety logic. Audio-only, proximity-only voice;
room-wide text chat. No video path exists.

## Implemented (unit tested: 17 tests)

- `src/proximity.ts` — Pure subscription manager over **server-verified**
  positions: subscribe ≤18 units / unsubscribe >22 (hysteresis), volume bands
  from shared-types, blocked/muted pair exclusion, per-listener cap
  (default nearest 12) so 50-player rooms stay bounded, deterministic diffs.
- `src/chat-safety.ts` — Chat pipeline: validation, profanity filter with
  leetspeak/spacing normalization (mask in standard mode, reject in
  restricted mode), link + personal-info (email/phone) detection, repeat/
  shouting spam detection, per-user rate limiting (halved in restricted
  mode), block list, moderation report model, HTML-escaped render-safe output.
  **Word-list filtering is a first layer, not complete moderation** — human
  review tooling (Phase 8) is still required.
- `src/voice-session.ts` — `VoiceService`: session auth via injected verifier
  (D1 sessions implementation included, hashed tokens), room-membership,
  proximity, block/mute authorization for publish/subscribe, mic-permission
  gate, self-mute, per-player mute, block, push-to-talk vs voice-activation
  state and visible mic status. Worker handler for
  `POST /api/voice/session|publish|subscribe|mute`.
- `SfuAdapter` interface is the seam for Cloudflare Realtime SFU. The App
  Secret is read only from Worker env (`wrangler secret put SFU_APP_SECRET`)
  and is never returned to clients (tested). A fake adapter exists only in tests.

## Not yet done (honest status)

- **Live Realtime SFU integration is not wired**: no SFU credentials exist yet,
  so the default Worker entry returns `503 Voice service is not configured yet`
  instead of pretending to work. SFU API details were deliberately not invented
  beyond the adapter interface.
- Real WebRTC audio, spatial rendering and mic capture need the Android client
  (Phase 5) plus SFU credentials.
- Room membership/positions must come from the room Durable Object (Phase 6);
  here they are an injected `RoomDirectory` interface.
- Chat persistence, moderation queue UI and audit logging are Phase 8.
- The starter profanity list is small; production needs a maintained,
  reviewed list and human moderation.

## Run

```bash
node --test backend/voice-service/test/*.test.ts
./node_modules/.bin/tsc -p backend/voice-service/tsconfig.json
```
