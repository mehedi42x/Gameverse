import { test } from "node:test";
import assert from "node:assert/strict";
import {
  signTicket, verifyTicket, handleMultiplayerRequest,
  type MultiplayerEnv,
} from "../src/index.ts";

const SECRET = "test-secret-at-least-16-chars";
const payload = {
  userId: "user-1", username: "Mehedi", characterType: "boy" as const,
  gameId: "game-1", roomId: "game-1:main",
};

test("ticket sign/verify round-trip", async () => {
  const token = await signTicket(payload, SECRET, 1000);
  const check = await verifyTicket(token, SECRET, 1030);
  assert.equal(check.ok, true);
  assert.ok(check.ok && check.payload.userId === "user-1" && check.payload.roomId === "game-1:main");
});

test("ticket rejects tampering, wrong secret, expiry and malformed input", async () => {
  const token = await signTicket(payload, SECRET, 1000, 60);
  const [body, sig] = token.split(".");
  // Tampered body (attacker tries to become another user / room).
  const forgedBody = Buffer.from(JSON.stringify({
    ...payload, userId: "admin", iat: 1000, exp: 999999, nonce: "x",
  })).toString("base64url");
  assert.deepEqual(await verifyTicket(`${forgedBody}.${sig}`, SECRET, 1030),
    { ok: false, reason: "bad_signature" });
  assert.deepEqual(await verifyTicket(token, "another-secret-16-chars+", 1030),
    { ok: false, reason: "bad_signature" });
  assert.deepEqual(await verifyTicket(token, SECRET, 1060), { ok: false, reason: "expired" });
  assert.deepEqual(await verifyTicket("garbage", SECRET, 1030), { ok: false, reason: "malformed" });
  assert.deepEqual(await verifyTicket(`${body}.`, SECRET, 1030), { ok: false, reason: "malformed" });
});

/** In-memory fakes — test only, never used by the Worker itself. */
function fakeEnv(overrides: {
  user?: Record<string, unknown> | null;
  game?: Record<string, unknown> | null;
} = {}): { env: MultiplayerEnv; forwarded: Request[] } {
  const forwarded: Request[] = [];
  const env: MultiplayerEnv = {
    ROOM_TICKET_SECRET: SECRET,
    DB: {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async first<T>() {
                if (sql.includes("sessions")) {
                  return (overrides.user === undefined
                    ? { id: "user-1", username: "Mehedi", character_type: "boy", suspended_at: null }
                    : overrides.user) as T;
                }
                return (overrides.game === undefined
                  ? { id: "game-1", status: "published", max_players: 50 }
                  : overrides.game) as T;
              },
            };
          },
        };
      },
    },
    ROOMS: {
      idFromName: (name: string) => name,
      get: () => ({
        async fetch(req: Request) {
          forwarded.push(req);
          return new Response("upgraded", { status: 200 });
        },
      }),
    },
  };
  return { env, forwarded };
}

const ticketRequest = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://api.gameverse.example/api/rooms/join-ticket", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer session-token", ...headers },
    body: JSON.stringify(body),
  });

test("join-ticket requires session, character and a published game", async () => {
  const now = 1_700_000_000_000;
  // No session.
  let { env } = fakeEnv({ user: null });
  let res = await handleMultiplayerRequest(ticketRequest({ gameId: "game-1" }), env, now);
  assert.equal(res.status, 401);
  // No character chosen yet.
  ({ env } = fakeEnv({ user: { id: "u", username: "x", character_type: null, suspended_at: null } }));
  res = await handleMultiplayerRequest(ticketRequest({ gameId: "game-1" }), env, now);
  assert.equal(res.status, 400);
  // Unpublished game.
  ({ env } = fakeEnv({ game: { id: "game-1", status: "draft", max_players: 20 } }));
  res = await handleMultiplayerRequest(ticketRequest({ gameId: "game-1" }), env, now);
  assert.equal(res.status, 403);
  // Happy path issues a verifiable ticket.
  ({ env } = fakeEnv());
  res = await handleMultiplayerRequest(ticketRequest({ gameId: "game-1" }), env, now);
  assert.equal(res.status, 200);
  const data = (await res.json()) as { ticket: string; roomId: string };
  assert.equal(data.roomId, "game-1:main");
  const check = await verifyTicket(data.ticket, SECRET, Math.floor(now / 1000));
  assert.equal(check.ok, true);
});

test("ws upgrade verifies ticket and forwards verified identity headers", async () => {
  const now = 1_700_000_000_000;
  const { env, forwarded } = fakeEnv();
  const ticket = await signTicket(payload, SECRET, Math.floor(now / 1000));
  const req = new Request(
    `https://api.gameverse.example/api/rooms/${encodeURIComponent("game-1:main")}/ws?ticket=${ticket}`,
    { headers: { upgrade: "websocket", "x-gv-user-id": "spoofed-admin" } },
  );
  const res = await handleMultiplayerRequest(req, env, now);
  assert.equal(res.status, 200);
  assert.equal(forwarded.length, 1);
  // Client-spoofed identity header is overwritten by the verified ticket.
  assert.equal(forwarded[0].headers.get("x-gv-user-id"), "user-1");
  assert.equal(forwarded[0].headers.get("x-gv-username"), "Mehedi");
  assert.equal(forwarded[0].headers.get("x-gv-character-type"), "boy");

  // Wrong room for the ticket.
  const wrongRoom = new Request(
    `https://api.gameverse.example/api/rooms/other-room/ws?ticket=${ticket}`,
    { headers: { upgrade: "websocket" } },
  );
  assert.equal((await handleMultiplayerRequest(wrongRoom, env, now)).status, 403);
  // No ticket.
  const noTicket = new Request(
    `https://api.gameverse.example/api/rooms/${encodeURIComponent("game-1:main")}/ws`,
    { headers: { upgrade: "websocket" } },
  );
  assert.equal((await handleMultiplayerRequest(noTicket, env, now)).status, 401);
  // Non-upgrade request.
  const plain = new Request(
    `https://api.gameverse.example/api/rooms/${encodeURIComponent("game-1:main")}/ws?ticket=${ticket}`,
  );
  assert.equal((await handleMultiplayerRequest(plain, env, now)).status, 426);
});
