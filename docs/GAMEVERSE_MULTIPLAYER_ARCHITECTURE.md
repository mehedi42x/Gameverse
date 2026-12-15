# GameVerse Multiplayer Architecture 2.0
Server-authoritative, client-predicted, interest-managed.
## Flow
App -> POST /lobby/join (Worker+D1 matchmaking, developer capacity 1-50, returns wsUrl) -> WS /api/games/:id/room/ws?lobbyId=&token= (Worker verifies session once + lobby membership) -> Durable Object RoomServer idFromName(game:lobby).
## Transport
Persistent WebSocket, Hibernation API (acceptWebSocket/serializeAttachment, rebuild on wake). Binary movement 20Hz 24B; snapshot 20Hz interest-filtered (<=30u 20Hz, <=80 6.7Hz, <=160 2Hz, else 1Hz); JSON welcome/join/leave/chat/correction; ping/pong RTT+jitter.
## Authority
RoomCore in-memory validates sequence, rate (40/s), bounds, speed/teleport/vertical vs protected controller (sprint 9). Corrections blended client-side. Economy/inventory/progression never client-authoritative. D1 only matchmaking/membership/persistence, never per packet. No KV room state.
## Client
Immediate local movement, seq+ack, remote snapshot buffer, 80ms interpolation, 150ms extrapolation cap, stale reject, reconnect exp backoff+jitter, HTTP heartbeat fallback (10s membership when WS up, 2s movement fallback when down). Voice separate proximity WebRTC mesh (SFU not configured). Chat room JSON via DO.
## Deploy
Workers Builds wrangler deploy applies wrangler.toml DO migration (new_sqlite_classes RoomServer) creating ROOMS binding. Rollback: old clients keep heartbeat; removing binding returns 503 on WS route and clients fall back.
## Limits
No delta compression/spatial grid (O(n^2) snapshot at 50, sim-verified), no TURN/SFU, no regional placement, device E2E pending.
