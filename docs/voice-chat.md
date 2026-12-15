# GameVerse Proximity Voice Chat

Audio-only proximity voice, **strictly lobby-scoped**: only players
currently in the same lobby (same game + room, fresh presence heartbeat)
can join, signal, or hear each other. Leaving the game/lobby disconnects
voice and deletes presence + pending signals. No video, ever.

## How it works

- **Media:** WebRTC mesh, peer-to-peer. The server never touches audio.
- **Signaling:** `POST/GET /api/voice/signal` (auth). Offer/answer/ICE
  mailbox in D1 (`voice_signals`, migration `0009_voice_signals.sql`).
  Payload ≤16 KB, rate limit 240/min/user, delivered signals are deleted
  on GET, anything older than 2 minutes is cleaned up.
  **Lobby rule enforced server-side:** both sender and receiver must have
  fresh presence in the same game+room, otherwise `403`. Reading signals
  also requires lobby presence.
- **Presence:** `POST /api/voice/presence {gameId, roomId, x, y, z, muted}`
  heartbeat (app: every 2 s); `GET` returns nearby lobby players within
  22 units with distance, volume, and band; `DELETE` leaves the lobby.
  Presence older than 15 s is stale (not nearby, cannot signal).
- **Proximity:** hearing distance 20 units — 0–5 loud (1.0), 5–10 normal
  (0.7), 10–15 quiet (0.4), 15–20 very quiet (0.15), >20 silent.
  Subscribe inside 18 units, unsubscribe beyond 22 (hysteresis).
  Per-peer volume is applied through a WebAudio `GainNode`.
- **App HUD (engine-controlled):** mic button next to chat — tap to join
  (microphone permission), tap again to mute/unmute; green ring while
  speaking (analyser), status pill shows muted/live + nearby names.
  Guests and denied permission get an honest status, voice stays off.
  Deterministic initiator (lower user id offers) avoids offer glare.
  Echo cancellation / noise suppression / auto-gain requested.

## Honest limitations

- **STUN only — no TURN, no SFU yet.** Players behind strict/symmetric
  NAT may fail to connect; the app shows "Couldn't connect (network/NAT)".
  Cloudflare Realtime SFU / TURN is the planned upgrade for scale and
  NAT traversal (mesh is fine for small nearby groups, not 50 talkers).
- Signaling is HTTP polling (1.5 s), not WebSocket — connection setup
  takes a few seconds.
- One room per game for now (`roomId: "main"`); the API already accepts
  other room ids for future lobbies/matchmaking.
- Not device-tested by us yet: needs two signed-in phones in the same
  game, within 20 units, both tapping the mic.
- No recording, no voice moderation tooling yet; block/report for voice
  is future work. Text chat remains separate.
