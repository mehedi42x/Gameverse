import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { isEconomyPath } from "../src/index.ts";

// Single-backend merge: gameverse-api serves the economy routes itself by
// delegating to handleEconomyRequest (backend/economy-service). These tests
// only exercise unauthenticated/health paths, so a minimal fake D1 that
// answers "no row" to everything is enough — with no session token the
// economy handler rejects before touching the DB.
function fakeDb() {
  const stmt = () => ({
    bind() { return this; },
    async first() { return null; },
    async all() { return { results: [] }; },
    async run() { return { success: true }; },
  });
  return {
    prepare: (_sql: string) => stmt(),
    batch: async (stmts: { run(): Promise<unknown> }[]) => {
      for (const s of stmts) await s.run();
      return [];
    },
  };
}

const env = { DB: fakeDb() as any, ALLOWED_ORIGIN: "https://example.com" };
const call = (method: string, path: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request(`https://api.test${path}`, { method, headers }), env);

test("GET /api/health still served by the api worker", async () => {
  const res = await call("GET", "/api/health");
  assert.equal(res.status, 200);
  const data = await res.json() as any;
  assert.equal(data.ok, true);
  assert.equal(data.service, "gameverse-api");
});

test("GET /api/economy/health delegated to the economy handler (200 + CORS wrap)", async () => {
  const res = await call("GET", "/api/economy/health", { origin: "https://example.com" });
  assert.equal(res.status, 200);
  const data = await res.json() as any;
  assert.equal(data.ok, true);
  assert.equal(data.service, "gv-economy");
  // reply() in the api worker wraps the delegated response with CORS.
  assert.equal(res.headers.get("access-control-allow-origin"), "https://example.com");
});

test("GET /api/economy/gv-wallet unauthenticated -> economy 401", async () => {
  const res = await call("GET", "/api/economy/gv-wallet");
  assert.equal(res.status, 401);
  const data = await res.json() as any;
  assert.equal(data.ok, false);
  assert.equal(data.code, "unauthorized");
});

test("GET /api/admin/economy/overview unauthenticated -> economy 401, not swallowed by /api/admin/* block", async () => {
  const res = await call("GET", "/api/admin/economy/overview");
  assert.equal(res.status, 401);
  const data = await res.json() as any;
  assert.equal(data.ok, false);
  // The api worker's own admin block returns { ok:false, error } with no
  // code field; "unauthorized" proves the economy handler answered.
  assert.equal(data.code, "unauthorized");
});

test("other economy families delegate too (game + developer), unauthenticated -> 401", async () => {
  for (const path of [
    "/api/games/g1/economy",
    "/api/games/g1/shop",
    "/api/games/g1/shop/purchase",
    "/api/developer/earnings",
    "/api/developer/payout-accounts",
    "/api/developer/games/g1/economy/settings",
  ]) {
    const res = await call("GET", path);
    assert.equal(res.status, 401, path);
    assert.equal((await res.json() as any).code, "unauthorized", path);
  }
});

test("isEconomyPath matches exactly the economy routes, no api-route conflicts", () => {
  for (const p of [
    "/api/economy/health", "/api/economy/gv-wallet", "/api/economy/payment-webhook",
    "/api/admin/economy/overview", "/api/admin/economy/payouts/p1/transition",
    "/api/developer/earnings", "/api/developer/payouts",
    "/api/developer/payouts/request", "/api/developer/payout-accounts",
    "/api/games/g1/economy", "/api/games/g1/wallet", "/api/games/g1/coin-packages",
    "/api/games/g1/coin-purchase", "/api/games/g1/shop",
    "/api/games/g1/shop/purchase", "/api/games/g1/transactions",
    "/api/developer/games/g1/economy/settings",
    "/api/developer/games/g1/economy/exchange-rate",
    "/api/developer/games/g1/economy/packages",
    "/api/developer/games/g1/economy/history",
    "/api/developer/games/g1/economy/shop-items",
  ]) assert.equal(isEconomyPath(p), true, p);

  for (const p of [
    "/api/health", "/api/games", "/api/games/g1", "/api/games/g1/scene",
    "/api/games/g1/package/latest", "/api/games/g1/package/download",
    "/api/games/g1/download-session", "/api/games/g1/install-record",
    "/api/games/g1/updates", "/api/games/g1/report",
    "/api/developer/games", "/api/developer/games/g1",
    "/api/developer/games/g1/versions", "/api/developer/games/g1/publish",
    "/api/developer/games/g1/rollback", "/api/developer/games/g1/unpublish",
    "/api/developer/games/g1/republish",
    "/api/admin/stats", "/api/admin/users", "/api/admin/reports",
    "/api/admin/audit", "/api/economyfoo", "/api/admin/economyfoo",
  ]) assert.equal(isEconomyPath(p), false, p);
});
