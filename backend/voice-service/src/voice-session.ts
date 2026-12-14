/**
 * Voice session authorization + SFU adapter boundary.
 *
 * Cloudflare Realtime SFU specifics are deliberately NOT invented here: the
 * SfuAdapter interface is the seam where the real SFU client will be wired
 * once SFU credentials exist. The SFU App Secret is read only from Worker
 * env (see createDefaultHandler) and is never returned to clients.
 *
 * Rules enforced here, server-side:
 * - audio only (publish kind is fixed to "audio"; there is no video path)
 * - publish/subscribe only inside the same room, with server-verified
 *   positions, proximity hysteresis, and block/mute exclusion
 * - microphone only after explicit permission; self-mute and
 *   push-to-talk / voice-activation state are tracked server-side so the
 *   visible mic status cannot be faked by a client
 */
import {
  distance, shouldSubscribeVoice, type Vec3,
} from "../../../packages/shared-types/src/index.ts";
import { BlockList } from "./chat-safety.ts";

export interface SessionIdentity {
  userId: string;
  username?: string;
}

/** Verifies a session token (D1 sessions table, same as the API Worker). */
export interface SessionVerifier {
  verify(token: string): Promise<SessionIdentity | null>;
}

export interface RoomMember {
  userId: string;
  position: Vec3;
  voiceEnabled: boolean;
  /** SFU track id once the member is publishing, else null. */
  audioTrackId: string | null;
}

/** Server-side room state (room Durable Object in production). */
export interface RoomDirectory {
  getMembers(roomId: string): Promise<RoomMember[] | null>;
}

/**
 * Adapter over the media SFU. A production implementation will call
 * Cloudflare Realtime SFU with the App Secret from Worker env; tests use a
 * fake. No method returns the secret or any credential to callers.
 */
export interface SfuAdapter {
  createSession(input: { userId: string; roomId: string }): Promise<{ sessionId: string }>;
  publishTrack(input: {
    sessionId: string; userId: string; kind: "audio";
  }): Promise<{ trackId: string }>;
  subscribeTrack(input: {
    sessionId: string; listenerId: string; speakerId: string; trackId: string;
  }): Promise<{ subscriptionId: string }>;
  closeSession(sessionId: string): Promise<void>;
}

export type MicMode = "push-to-talk" | "voice-activation";
export type MicStatus = "no-permission" | "muted" | "push-to-talk-idle" | "live";

export interface VoiceSessionState {
  sessionId: string;
  userId: string;
  roomId: string;
  micPermission: boolean;
  micMode: MicMode;
  selfMuted: boolean;
  pushToTalkPressed: boolean;
  publishingTrackId: string | null;
  subscriptions: Map<string, string>; // speakerId -> subscriptionId
  mutedPlayers: Set<string>;
}

export class VoiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function micStatusOf(s: VoiceSessionState): MicStatus {
  if (!s.micPermission) return "no-permission";
  if (s.selfMuted) return "muted";
  if (s.micMode === "push-to-talk" && !s.pushToTalkPressed) return "push-to-talk-idle";
  return "live";
}

/** True only when audio may actually flow from this session. */
export function isTransmitting(s: VoiceSessionState): boolean {
  return micStatusOf(s) === "live" && s.publishingTrackId !== null;
}

export interface VoiceServiceDeps {
  verifier: SessionVerifier;
  rooms: RoomDirectory;
  sfu: SfuAdapter;
  blocks?: BlockList;
}

export class VoiceService {
  private readonly deps: VoiceServiceDeps;
  readonly blocks: BlockList;
  private sessions = new Map<string, VoiceSessionState>();

  constructor(deps: VoiceServiceDeps) {
    this.deps = deps;
    this.blocks = deps.blocks ?? new BlockList();
  }

  private async authenticate(token: string | null): Promise<SessionIdentity> {
    if (!token) throw new VoiceError(401, "Not signed in");
    const identity = await this.deps.verifier.verify(token);
    if (!identity) throw new VoiceError(401, "Invalid or expired session");
    return identity;
  }

  private ownSession(userId: string, sessionId: string): VoiceSessionState {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId !== userId) throw new VoiceError(404, "Voice session not found");
    return session;
  }

  private async roomMembers(roomId: string): Promise<RoomMember[]> {
    const members = await this.deps.rooms.getMembers(roomId);
    if (!members) throw new VoiceError(404, "Room not found");
    return members;
  }

  async createSession(token: string | null, roomId: string): Promise<{
    sessionId: string; userId: string; roomId: string; micStatus: MicStatus;
  }> {
    const identity = await this.authenticate(token);
    const members = await this.roomMembers(roomId);
    if (!members.some((m) => m.userId === identity.userId)) {
      throw new VoiceError(403, "You are not in this room");
    }
    const { sessionId } = await this.deps.sfu.createSession({ userId: identity.userId, roomId });
    const state: VoiceSessionState = {
      sessionId,
      userId: identity.userId,
      roomId,
      micPermission: false, // never assumed; client must report the OS grant
      micMode: "push-to-talk",
      selfMuted: false,
      pushToTalkPressed: false,
      publishingTrackId: null,
      subscriptions: new Map(),
      mutedPlayers: new Set(),
    };
    this.sessions.set(sessionId, state);
    return { sessionId, userId: identity.userId, roomId, micStatus: micStatusOf(state) };
  }

  async setMicPermission(token: string | null, sessionId: string, granted: boolean): Promise<MicStatus> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    session.micPermission = granted === true;
    if (!session.micPermission) session.pushToTalkPressed = false;
    return micStatusOf(session);
  }

  async setMicMode(token: string | null, sessionId: string, mode: MicMode): Promise<MicStatus> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    if (mode !== "push-to-talk" && mode !== "voice-activation") {
      throw new VoiceError(400, "micMode must be 'push-to-talk' or 'voice-activation'");
    }
    session.micMode = mode;
    return micStatusOf(session);
  }

  async setSelfMuted(token: string | null, sessionId: string, muted: boolean): Promise<MicStatus> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    session.selfMuted = muted === true;
    return micStatusOf(session);
  }

  async setPushToTalk(token: string | null, sessionId: string, pressed: boolean): Promise<MicStatus> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    session.pushToTalkPressed = pressed === true;
    return micStatusOf(session);
  }

  /** Mute/unmute another player for this listener only. */
  async setPlayerMuted(
    token: string | null, sessionId: string, speakerId: string, muted: boolean,
  ): Promise<void> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    if (muted) session.mutedPlayers.add(speakerId);
    else session.mutedPlayers.delete(speakerId);
  }

  /** Block another player (voice + chat): also drops any live subscription. */
  async blockPlayer(token: string | null, sessionId: string, otherUserId: string): Promise<void> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    this.blocks.block(identity.userId, otherUserId);
    session.subscriptions.delete(otherUserId);
  }

  async publish(token: string | null, sessionId: string): Promise<{ trackId: string; micStatus: MicStatus }> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    if (!session.micPermission) {
      throw new VoiceError(403, "Microphone permission has not been granted");
    }
    const members = await this.roomMembers(session.roomId);
    if (!members.some((m) => m.userId === identity.userId)) {
      throw new VoiceError(403, "You are not in this room");
    }
    if (!session.publishingTrackId) {
      const { trackId } = await this.deps.sfu.publishTrack({
        sessionId, userId: identity.userId, kind: "audio",
      });
      session.publishingTrackId = trackId;
    }
    return { trackId: session.publishingTrackId, micStatus: micStatusOf(session) };
  }

  /**
   * Authorize + create a subscription to a nearby speaker. Denied when:
   * different room / not a member, speaker not publishing, too far
   * (hysteresis-aware), blocked in either direction, or muted by listener.
   */
  async subscribe(
    token: string | null, sessionId: string, speakerId: string,
  ): Promise<{ subscriptionId: string; speakerId: string; distance: number }> {
    const identity = await this.authenticate(token);
    const session = this.ownSession(identity.userId, sessionId);
    if (speakerId === identity.userId) throw new VoiceError(400, "Cannot subscribe to yourself");
    if (this.blocks.isBlockedBetween(identity.userId, speakerId)) {
      throw new VoiceError(403, "This player is blocked");
    }
    if (session.mutedPlayers.has(speakerId)) throw new VoiceError(403, "This player is muted");

    const members = await this.roomMembers(session.roomId);
    const listener = members.find((m) => m.userId === identity.userId);
    const speaker = members.find((m) => m.userId === speakerId);
    if (!listener) throw new VoiceError(403, "You are not in this room");
    if (!speaker) throw new VoiceError(403, "Speaker is not in this room");
    if (!speaker.voiceEnabled || !speaker.audioTrackId) {
      throw new VoiceError(409, "Speaker is not publishing voice");
    }
    const d = distance(listener.position, speaker.position);
    const already = session.subscriptions.has(speakerId);
    if (!shouldSubscribeVoice(d, already)) {
      throw new VoiceError(403, "Speaker is too far away for proximity voice");
    }
    if (already) {
      return { subscriptionId: session.subscriptions.get(speakerId)!, speakerId, distance: d };
    }
    const { subscriptionId } = await this.deps.sfu.subscribeTrack({
      sessionId, listenerId: identity.userId, speakerId, trackId: speaker.audioTrackId,
    });
    session.subscriptions.set(speakerId, subscriptionId);
    return { subscriptionId, speakerId, distance: d };
  }

  async closeSession(token: string | null, sessionId: string): Promise<void> {
    const identity = await this.authenticate(token);
    this.ownSession(identity.userId, sessionId);
    this.sessions.delete(sessionId);
    await this.deps.sfu.closeSession(sessionId);
  }

  /** Visible mic status for a session (for room UI indicators). */
  statusOf(sessionId: string): MicStatus | null {
    const session = this.sessions.get(sessionId);
    return session ? micStatusOf(session) : null;
  }
}

// ---------------------------------------------------------------------------
// Worker wrapper
// ---------------------------------------------------------------------------

export interface VoiceEnv {
  DB?: D1Database;
  /** Cloudflare Realtime SFU App Secret. Worker secret only; never returned. */
  SFU_APP_SECRET?: string;
  SFU_APP_ID?: string;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Session verifier backed by the D1 sessions table (hashed tokens). */
export class D1SessionVerifier implements SessionVerifier {
  private readonly db: D1Database;
  constructor(db: D1Database) {
    this.db = db;
  }
  async verify(token: string): Promise<SessionIdentity | null> {
    const row = await this.db.prepare(
      `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.suspended_at IS NULL`,
    ).bind(await sha256Hex(token)).first<{ id: string; username: string }>();
    return row ? { userId: row.id, username: row.username } : null;
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json" },
  });
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const v = await req.json();
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function bearerToken(req: Request): string | null {
  const auth = req.headers.get("authorization");
  return auth?.startsWith("Bearer ") ? auth.slice(7) : null;
}

/** Build the fetch handler around an injected VoiceService (tests use fakes). */
export function createFetchHandler(service: VoiceService) {
  return async (req: Request): Promise<Response> => {
    const path = new URL(req.url).pathname;
    if (req.method !== "POST") return json({ ok: false, error: "Not found" }, 404);
    const token = bearerToken(req);
    const body = await readBody(req);
    try {
      if (path === "/api/voice/session") {
        const roomId = typeof body.roomId === "string" ? body.roomId : "";
        if (!roomId) return json({ ok: false, error: "roomId is required" }, 400);
        return json({ ok: true, ...(await service.createSession(token, roomId)) }, 201);
      }
      if (path === "/api/voice/publish") {
        const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
        if (typeof body.micPermission === "boolean") {
          await service.setMicPermission(token, sessionId, body.micPermission);
        }
        return json({ ok: true, ...(await service.publish(token, sessionId)) });
      }
      if (path === "/api/voice/subscribe") {
        const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
        const speakerId = typeof body.speakerId === "string" ? body.speakerId : "";
        if (!sessionId || !speakerId) {
          return json({ ok: false, error: "sessionId and speakerId are required" }, 400);
        }
        return json({ ok: true, ...(await service.subscribe(token, sessionId, speakerId)) });
      }
      if (path === "/api/voice/mute") {
        const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
        const micStatus = await service.setSelfMuted(token, sessionId, body.muted === true);
        return json({ ok: true, micStatus });
      }
      return json({ ok: false, error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof VoiceError) return json({ ok: false, error: e.message }, e.status);
      console.error(e);
      return json({ ok: false, error: "Internal error" }, 500);
    }
  };
}

/**
 * Default Worker entry. Until the real SFU adapter + room directory are wired
 * (Phase 6/7 deployment), voice endpoints honestly return 503 instead of
 * pretending to work. The App Secret is only checked for presence here; it is
 * never included in any response.
 */
export default {
  async fetch(req: Request, env: VoiceEnv): Promise<Response> {
    void req;
    if (!env.SFU_APP_SECRET || !env.SFU_APP_ID || !env.DB) {
      return json({ ok: false, error: "Voice service is not configured yet" }, 503);
    }
    return json({ ok: false, error: "Voice SFU adapter is not wired yet" }, 503);
  },
};
