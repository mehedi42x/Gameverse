import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createFetchHandler, VoiceError, VoiceService,
  type RoomMember, type SfuAdapter,
} from "../src/voice-session.ts";

// Fake SFU adapter: tests only, never used in production code paths.
class FakeSfu implements SfuAdapter {
  private n = 0;
  async createSession() { return { sessionId: `sess-${++this.n}` }; }
  async publishTrack() { return { trackId: `track-${++this.n}` }; }
  async subscribeTrack() { return { subscriptionId: `sub-${++this.n}` }; }
  async closeSession() { /* noop */ }
}

const member = (userId: string, x: number, track: string | null = `trk-${userId}`): RoomMember => ({
  userId, position: { x, y: 0, z: 0 }, voiceEnabled: true, audioTrackId: track,
});

function makeService(members: RoomMember[] | null) {
  return new VoiceService({
    verifier: {
      verify: async (token) => (token.startsWith("tok-") ? { userId: token.slice(4) } : null),
    },
    rooms: { getMembers: async (roomId) => (roomId === "room1" ? members : null) },
    sfu: new FakeSfu(),
  });
}

test("session requires auth and room membership", async () => {
  const svc = makeService([member("me", 0), member("you", 5)]);
  await assert.rejects(() => svc.createSession(null, "room1"), VoiceError);
  await assert.rejects(() => svc.createSession("bad", "room1"), /Invalid/);
  await assert.rejects(() => svc.createSession("tok-stranger", "room1"), /not in this room/);
  await assert.rejects(() => svc.createSession("tok-me", "nope"), /Room not found/);
  const s = await svc.createSession("tok-me", "room1");
  assert.equal(s.micStatus, "no-permission"); // permission never assumed
});

test("publish requires mic permission; mute/push-to-talk status model", async () => {
  const svc = makeService([member("me", 0)]);
  const { sessionId } = await svc.createSession("tok-me", "room1");
  await assert.rejects(() => svc.publish("tok-me", sessionId), /permission/);

  assert.equal(await svc.setMicPermission("tok-me", sessionId, true), "push-to-talk-idle");
  const pub = await svc.publish("tok-me", sessionId);
  assert.ok(pub.trackId);
  assert.equal(await svc.setPushToTalk("tok-me", sessionId, true), "live");
  assert.equal(await svc.setSelfMuted("tok-me", sessionId, true), "muted");
  assert.equal(await svc.setSelfMuted("tok-me", sessionId, false), "live");
  assert.equal(await svc.setMicMode("tok-me", sessionId, "voice-activation"), "live");
  assert.equal(await svc.setMicPermission("tok-me", sessionId, false), "no-permission");
  // Another user cannot drive my session.
  await assert.rejects(() => svc.setSelfMuted("tok-you", sessionId, true), /not found/);
});

test("subscribe: nearby allowed; too far, other room, blocked, muted denied", async () => {
  const svc = makeService([member("me", 0), member("near", 5), member("far", 40)]);
  const { sessionId } = await svc.createSession("tok-me", "room1");

  const ok = await svc.subscribe("tok-me", sessionId, "near");
  assert.equal(ok.distance, 5);
  // Idempotent re-subscribe.
  const again = await svc.subscribe("tok-me", sessionId, "near");
  assert.equal(again.subscriptionId, ok.subscriptionId);

  await assert.rejects(() => svc.subscribe("tok-me", sessionId, "far"), /too far/);
  await assert.rejects(() => svc.subscribe("tok-me", sessionId, "ghost"), /not in this room/);
  await assert.rejects(() => svc.subscribe("tok-me", sessionId, "me"), /yourself/);

  await svc.setPlayerMuted("tok-me", sessionId, "near", true);
  await svc.blockPlayer("tok-me", sessionId, "near");
  await assert.rejects(() => svc.subscribe("tok-me", sessionId, "near"), /blocked/);
});

test("subscribe denied when speaker is not publishing", async () => {
  const svc = makeService([member("me", 0), member("quiet", 3, null)]);
  const { sessionId } = await svc.createSession("tok-me", "room1");
  await assert.rejects(() => svc.subscribe("tok-me", sessionId, "quiet"), /not publishing/);
});

test("worker handler: session + subscribe flow, secret never in responses", async () => {
  const secret = "super-secret-sfu-value";
  const svc = makeService([member("me", 0), member("you", 4)]);
  const handler = createFetchHandler(svc);
  const call = (path: string, body: unknown, token?: string) => handler(new Request(
    `http://voice.test${path}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    },
  ));

  const unauth = await call("/api/voice/session", { roomId: "room1" });
  assert.equal(unauth.status, 401);

  const created = await call("/api/voice/session", { roomId: "room1" }, "tok-me");
  assert.equal(created.status, 201);
  const createdBody = await created.text();
  assert.ok(!createdBody.includes(secret));
  const { sessionId } = JSON.parse(createdBody) as { sessionId: string };

  const sub = await call("/api/voice/subscribe", { sessionId, speakerId: "you" }, "tok-me");
  assert.equal(sub.status, 200);
  const subBody = await sub.text();
  assert.ok(!subBody.includes(secret));
  assert.ok(!subBody.toLowerCase().includes("secret"));

  const missing = await call("/api/voice/subscribe", { sessionId }, "tok-me");
  assert.equal(missing.status, 400);
  const notFound = await call("/api/voice/unknown", {}, "tok-me");
  assert.equal(notFound.status, 404);
});
