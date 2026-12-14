import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AppRouter, parseDeepLink, applyDeepLink, InMemoryTokenStorage,
  CapacitorTokenStorage, GameVerseApi, MicrophoneGate, LifecycleHandler,
} from "../src/index.ts";
import type { FetchLike } from "../src/index.ts";

test("router: public screens open logged-out, guarded screens redirect to login", () => {
  const r = new AppRouter();
  assert.equal(r.navigate("home").ok, true);
  assert.equal(r.navigate("discovery").ok, true);
  const blocked = r.navigate("library");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.screen, "login");
  assert.equal(blocked.redirectedFrom, "library");
  assert.equal(r.navigate("profile").ok, false);
  r.setLoggedIn(true);
  assert.equal(r.navigate("library").ok, true);
  assert.equal(r.navigate("profile").ok, true);
  assert.equal(r.navigate("voice-settings").ok, true);
  // Logged-in users bounce off login/register to home.
  assert.equal(r.navigate("login").screen, "home");
  // Logout from a guarded screen returns to login.
  r.navigate("friends");
  r.setLoggedIn(false);
  assert.equal(r.screen, "login");
});

test("router: game screens need a selected game; back stack works", () => {
  const r = new AppRouter();
  r.setLoggedIn(true);
  assert.equal(r.navigate("game-details").ok, false);
  assert.equal(r.navigate("game-details", { gameId: "game-1" }).ok, true);
  assert.equal(r.navigate("game").ok, true);
  assert.equal(r.back(), "game-details");
});

test("deep links parse valid and reject invalid", () => {
  assert.deepEqual(parseDeepLink("gameverse://game/game-1"),
    { kind: "game", gameId: "game-1" });
  assert.deepEqual(parseDeepLink("gameverse://library"),
    { kind: "screen", screen: "library" });
  assert.equal(parseDeepLink("https://gameverse.example/game/1").kind, "invalid");
  assert.equal(parseDeepLink("gameverse://game/../etc").kind, "invalid");
  assert.equal(parseDeepLink("gameverse://game/").kind, "invalid");
  assert.equal(parseDeepLink("gameverse://unknown").kind, "invalid");
  assert.equal(parseDeepLink("not a url").kind, "invalid");

  const r = new AppRouter();
  const res = applyDeepLink(r, "gameverse://game/game-9");
  assert.equal(res.ok, true);
  assert.equal(r.screen, "game-details");
  assert.equal(r.selectedGameId, "game-9");
  // Guarded deep link while logged out lands on login.
  assert.equal(applyDeepLink(r, "gameverse://library").screen, "login");
});

test("token storage round-trip (in-memory and Capacitor Preferences adapter)", async () => {
  const mem = new InMemoryTokenStorage();
  assert.equal(await mem.getToken(), null);
  await mem.setToken("tok-1");
  assert.equal(await mem.getToken(), "tok-1");
  await mem.clearToken();
  assert.equal(await mem.getToken(), null);

  const store = new Map<string, string>();
  const prefs = {
    get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => { store.set(key, value); },
    remove: async ({ key }: { key: string }) => { store.delete(key); },
  };
  const cap = new CapacitorTokenStorage(prefs);
  await cap.setToken("tok-2");
  assert.equal(await cap.getToken(), "tok-2");
  await cap.clearToken();
  assert.equal(await cap.getToken(), null);
});

test("API client stores Bearer token on login and sends it afterwards", async () => {
  const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, headers: init?.headers });
    const payload = url.endsWith("/api/auth/login")
      ? { ok: true, token: "secret-token", user: { id: "u1", username: "mehedi", email: "a@b.com", characterType: "boy", developerEnabled: false } }
      : { ok: true, user: { id: "u1", username: "mehedi", email: "a@b.com", characterType: "boy", developerEnabled: false } };
    return { ok: true, status: 200, json: async () => payload };
  };
  const storage = new InMemoryTokenStorage();
  const api = new GameVerseApi("https://api.example.com/", storage, fetchFn);
  const user = await api.login("a@b.com", "Str0ngPassw0rd");
  assert.equal(user.username, "mehedi");
  assert.equal(await storage.getToken(), "secret-token");
  await api.me();
  assert.equal(calls[1].headers?.authorization, "Bearer secret-token");
  await api.logout();
  assert.equal(await storage.getToken(), null);
});

test("microphone is only requested after an explicit user action", async () => {
  let requests = 0;
  const gate = new MicrophoneGate({
    check: async () => "unknown",
    request: async () => { requests++; return "granted"; },
  });
  await assert.rejects(() => gate.requestFromUserAction(false), /explicit user action/);
  assert.equal(requests, 0); // no prompt was triggered
  assert.equal(gate.canUseVoice, false);
  assert.equal(await gate.requestFromUserAction(true), "granted");
  assert.equal(requests, 1);
  assert.equal(gate.canUseVoice, true);
});

test("lifecycle: background pauses, foreground resumes only if it was running", () => {
  const game = {
    state: "running",
    pause() { this.state = "paused"; },
    resume() { this.state = "running"; },
  };
  const life = new LifecycleHandler(game);
  assert.equal(life.onAppStateChange(false), "paused");
  assert.equal(game.state, "paused");
  assert.equal(life.onAppStateChange(true), "resumed");
  assert.equal(game.state, "running");
  // User-paused game must not auto-resume on foreground.
  game.state = "paused";
  assert.equal(life.onAppStateChange(false), "none");
  assert.equal(life.onAppStateChange(true), "none");
  assert.equal(game.state, "paused");
});
