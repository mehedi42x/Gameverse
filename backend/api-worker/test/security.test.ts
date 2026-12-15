import { test } from "node:test";
import assert from "node:assert/strict";
import { csrfBlocked, isAllowedOrigin, queryTokenAllowed, pruneRateBuckets } from "../src/security.ts";
import { verifyPassword } from "../src/auth.ts";
import worker from "../src/index.ts";

const req = (method: string, headers: Record<string, string>) =>
  new Request("https://api.example/api/me/character", { method, headers });

test("CSRF: cookie POST from evil origin blocked, allowed/bearer/GET pass", () => {
  assert.equal(csrfBlocked(req("POST", { cookie: "gv_session=x", origin: "https://evil.example" })), true);
  assert.equal(csrfBlocked(req("POST", { cookie: "gv_session=x", origin: "https://gameverse-website.pages.dev" })), false);
  assert.equal(csrfBlocked(req("POST", { cookie: "gv_session=x", authorization: "Bearer t", origin: "https://evil.example" })), false);
  assert.equal(csrfBlocked(req("GET", { cookie: "gv_session=x", origin: "https://evil.example" })), false);
  assert.equal(csrfBlocked(req("POST", { cookie: "gv_session=x", "sec-fetch-site": "cross-site" })), true);
});
test("origin allowlist + query token only for room WS", () => {
  assert.equal(isAllowedOrigin("https://localhost"), true);
  assert.equal(isAllowedOrigin("https://evil.example"), false);
  assert.equal(queryTokenAllowed("/api/games/abc/room/ws"), true);
  assert.equal(queryTokenAllowed("/api/me"), false);
});
test("rate buckets prune bounded", () => {
  const m = new Map(Array.from({ length: 100 }, (_, i) => [`k${i}`, { n: 1, reset: 0 }]));
  pruneRateBuckets(m, Date.now(), 10); assert.ok(m.size <= 10);
});
test("verifyPassword rejects malformed/DoS hashes", async () => {
  assert.equal(await verifyPassword("x", "pbkdf2-sha256$999999999$AAAA$AAAA"), false);
  assert.equal(await verifyPassword("x", "pbkdf2-sha256$100000$!!!$AAAA"), false);
});
test("handler: CSRF 403 and query-token not accepted on /api/me", async () => {
  const env = { DB: { prepare: () => { throw new Error("no db"); } } } as never;
  const r1 = await worker.fetch(req("POST", { cookie: "gv_session=x", origin: "https://evil.example" }), env);
  assert.equal(r1.status, 403);
  const r2 = await worker.fetch(new Request("https://api.example/api/me?token=abc"), env);
  assert.equal(r2.status, 401);
  const r3 = await worker.fetch(new Request("https://api.example/api/health", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), env);
  assert.equal(r3.status, 403);
});
