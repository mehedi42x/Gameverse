/**
 * GameVerse multiplayer Worker (Phase 6).
 *
 *  - POST /api/rooms/join-ticket — verifies the caller's session against D1
 *    (same sessions table as the API Worker), checks the game is published,
 *    and issues a short-lived HMAC-signed room ticket. The signing secret
 *    comes from the ROOM_TICKET_SECRET Worker secret — never hardcoded.
 *  - GET /api/rooms/:roomId/ws?ticket=... — verifies the ticket, then
 *    forwards the WebSocket upgrade to the room Durable Object with the
 *    verified identity in internal headers. The client cannot set those
 *    headers itself because the DO is only reachable through this Worker.
 */
import { isCharacterType, type CharacterType } from "../../../packages/shared-types/src/index.ts";

export interface RoomTicketPayload {
  userId: string;
  username: string;
  characterType: CharacterType;
  gameId: string;
  roomId: string;
  iat: number; // seconds
  exp: number; // seconds
  nonce: string;
}

const TICKET_TTL_SECONDS = 60;
const ROOM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;

/* ------------------------------------------------------------------ */
/* Ticket sign / verify (HMAC-SHA256 via WebCrypto)                    */
/* ------------------------------------------------------------------ */

function base64UrlEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (!secret || secret.length < 16) throw new Error("ROOM_TICKET_SECRET is not configured");
  return crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
}

export async function signTicket(
  payload: Omit<RoomTicketPayload, "iat" | "exp" | "nonce">,
  secret: string,
  nowSeconds: number,
  ttlSeconds = TICKET_TTL_SECONDS,
): Promise<string> {
  const full: RoomTicketPayload = {
    ...payload,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
    nonce: crypto.randomUUID(),
  };
  const body = base64UrlEncode(new TextEncoder().encode(JSON.stringify(full)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(body));
  return `${body}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export type TicketCheck =
  | { ok: true; payload: RoomTicketPayload }
  | { ok: false; reason: "malformed" | "bad_signature" | "expired" | "invalid_payload" };

export async function verifyTicket(
  token: string,
  secret: string,
  nowSeconds: number,
): Promise<TicketCheck> {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "malformed" };
  let signature: Uint8Array;
  try {
    signature = base64UrlDecode(parts[1]);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const valid = await crypto.subtle.verify(
    "HMAC", await hmacKey(secret), signature as BufferSource,
    new TextEncoder().encode(parts[0]),
  );
  if (!valid) return { ok: false, reason: "bad_signature" };
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof payload !== "object" || payload === null) return { ok: false, reason: "invalid_payload" };
  const p = payload as Record<string, unknown>;
  if (
    typeof p.userId !== "string" || !p.userId ||
    typeof p.username !== "string" || !p.username ||
    !isCharacterType(p.characterType) ||
    typeof p.gameId !== "string" || !p.gameId ||
    typeof p.roomId !== "string" || !ROOM_ID_RE.test(p.roomId) ||
    typeof p.iat !== "number" || typeof p.exp !== "number" ||
    typeof p.nonce !== "string" || !p.nonce
  ) {
    return { ok: false, reason: "invalid_payload" };
  }
  if (nowSeconds >= (p.exp as number)) return { ok: false, reason: "expired" };
  return { ok: true, payload: p as unknown as RoomTicketPayload };
}

/* ------------------------------------------------------------------ */
/* Worker handler (structural interfaces so tests can inject fakes)    */
/* ------------------------------------------------------------------ */

export interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
    };
  };
}

export interface RoomStubLike {
  fetch(request: Request): Promise<Response>;
}

export interface RoomsNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): RoomStubLike;
}

export interface MultiplayerEnv {
  DB: D1Like;
  ROOMS: RoomsNamespaceLike;
  ROOM_TICKET_SECRET: string;
}

interface SessionUserRow {
  id: string;
  username: string;
  character_type: string | null;
  suspended_at: string | null;
}

interface GameRow {
  id: string;
  status: string;
  max_players: number;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sessionUser(req: Request, env: MultiplayerEnv): Promise<SessionUserRow | null> {
  const auth = req.headers.get("authorization");
  const cookieToken = /(?:^|;\s*)gv_session=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : cookieToken;
  if (!token) return null;
  return env.DB.prepare(
    `SELECT u.id, u.username, u.character_type, u.suspended_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
  ).bind(await hashToken(token)).first<SessionUserRow>();
}

export async function handleMultiplayerRequest(
  req: Request,
  env: MultiplayerEnv,
  nowMs: number = Date.now(),
): Promise<Response> {
  const url = new URL(req.url);
  const nowSeconds = Math.floor(nowMs / 1000);

  if (url.pathname === "/api/rooms/join-ticket" && req.method === "POST") {
    const user = await sessionUser(req, env);
    if (!user) return json({ ok: false, error: "Not signed in" }, 401);
    if (user.suspended_at) return json({ ok: false, error: "This account is suspended" }, 403);
    if (!isCharacterType(user.character_type)) {
      return json({ ok: false, error: "Choose your Boy/Girl character first" }, 400);
    }
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return json({ ok: false, error: "Invalid JSON body" }, 400);
    }
    const gameId = typeof body.gameId === "string" ? body.gameId : "";
    if (!gameId) return json({ ok: false, error: "gameId is required" }, 400);
    const game = await env.DB.prepare(
      "SELECT id, status, max_players FROM games WHERE id = ?",
    ).bind(gameId).first<GameRow>();
    if (!game) return json({ ok: false, error: "Game not found" }, 404);
    if (game.status !== "published") {
      return json({ ok: false, error: "Game is not published" }, 403);
    }
    const roomId = typeof body.roomId === "string" && body.roomId ? body.roomId : `${gameId}:main`;
    if (!ROOM_ID_RE.test(roomId)) return json({ ok: false, error: "Invalid roomId" }, 400);

    const ticket = await signTicket(
      {
        userId: user.id,
        username: user.username,
        characterType: user.character_type,
        gameId,
        roomId,
      },
      env.ROOM_TICKET_SECRET,
      nowSeconds,
    );
    return json({
      ok: true,
      ticket,
      roomId,
      gameId,
      maxPlayers: game.max_players,
      expiresAt: new Date((nowSeconds + TICKET_TTL_SECONDS) * 1000).toISOString(),
      wsPath: `/api/rooms/${encodeURIComponent(roomId)}/ws`,
    });
  }

  const wsMatch = /^\/api\/rooms\/([^/]+)\/ws$/.exec(url.pathname);
  if (wsMatch && req.method === "GET") {
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return json({ ok: false, error: "Expected WebSocket upgrade" }, 426);
    }
    const roomId = decodeURIComponent(wsMatch[1]);
    const ticket = url.searchParams.get("ticket") ?? "";
    const check = await verifyTicket(ticket, env.ROOM_TICKET_SECRET, nowSeconds);
    if (!check.ok) return json({ ok: false, error: `Invalid ticket: ${check.reason}` }, 401);
    if (check.payload.roomId !== roomId) {
      return json({ ok: false, error: "Ticket is for a different room" }, 403);
    }
    const stub = env.ROOMS.get(env.ROOMS.idFromName(roomId));
    const forwarded = new Request(req.url, req);
    // Identity comes from the verified ticket only; overwrite anything the
    // client tried to set.
    forwarded.headers.set("x-gv-user-id", check.payload.userId);
    forwarded.headers.set("x-gv-username", check.payload.username);
    forwarded.headers.set("x-gv-character-type", check.payload.characterType);
    forwarded.headers.set("x-gv-game-id", check.payload.gameId);
    forwarded.headers.set("x-gv-room-id", check.payload.roomId);
    return stub.fetch(forwarded);
  }

  return json({ ok: false, error: "Not found" }, 404);
}

export default {
  async fetch(req: Request, env: MultiplayerEnv): Promise<Response> {
    try {
      return await handleMultiplayerRequest(req, env);
    } catch (e) {
      console.error(e);
      return json({ ok: false, error: "Internal error" }, 500);
    }
  },
};
