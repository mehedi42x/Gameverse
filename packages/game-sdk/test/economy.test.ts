import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EconomyClient, EconomyApiError, EconomyResponseError,
  type EconomyTransport, type EconomyTransportRequest, type PurchaseConfirmation,
} from "../src/economy.ts";
import { SdkValidationError } from "../src/index.ts";

function fakeTransport(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: EconomyTransportRequest[] = [];
  const transport: EconomyTransport = async (req) => {
    calls.push(req);
    const route = routes[`${req.method} ${req.path}`];
    if (!route) return { status: 404, body: { ok: false, error: "not found" } };
    return { status: route.status ?? 200, body: route.body };
  };
  return { transport, calls };
}

const BASE_ROUTES = {
  "GET /api/economy/gv-wallet": { body: { ok: true, wallet: { balance: 50, frozen: false } } },
  "GET /api/games/game1/wallet": { body: { ok: true, wallet: { balance: 1200, coinName: "Adventure Coin" } } },
  "GET /api/games/game1/economy": { body: { ok: true, economy: { coinName: "Adventure Coin", exchangeRate: 100 } } },
  "GET /api/games/game1/coin-packages": {
    body: { ok: true, packages: [
      { id: "pkg1", gvCost: 1, bonusG: 0 },
      { id: "pkg10", gvCost: 10, bonusG: 50 },
    ] },
  },
  "GET /api/games/game1/shop": {
    body: { ok: true, items: [
      { id: "pass1", name: "Premium Pass", description: "", priceCurrency: "GV", priceAmount: 20 },
      { id: "sword1", name: "Sword", description: "", priceCurrency: "G", priceAmount: 500 },
    ] },
  },
  "POST /api/games/game1/coin-purchase": {
    body: { ok: true, transaction: { id: "tx1", gvSpent: 10, gReceived: 1050, gvBalanceAfter: 40, gameBalanceAfter: 2250 } },
  },
  "POST /api/games/game1/shop/purchase": {
    body: { ok: true, transaction: { id: "tx2", gvSpent: 20, gReceived: null, gvBalanceAfter: 30, gameBalanceAfter: null } },
  },
};

function client(
  confirm: (s: PurchaseConfirmation) => Promise<boolean>,
  routes: Record<string, { status?: number; body: unknown }> = BASE_ROUTES,
) {
  const { transport, calls } = fakeTransport(routes);
  return {
    calls,
    economy: new EconomyClient({ transport, confirmPurchase: confirm, gameId: "game1" }),
  };
}

test("reads: GV balance, game balance, rate, packages, shop items", async () => {
  const { economy } = client(async () => true);
  assert.deepEqual(await economy.getGVBalance(), { balance: 50, frozen: false });
  assert.deepEqual(await economy.getGameBalance("game1"),
    { gameId: "game1", balance: 1200, coinName: "Adventure Coin" });
  assert.deepEqual(await economy.getExchangeRate("game1"),
    { gameId: "game1", coinName: "Adventure Coin", gPerGv: 100 });
  const packages = await economy.getCoinPackages("game1");
  assert.equal(packages[1].gReceived, 1050); // 10 GV * 100 + 50 bonus
  const items = await economy.getShopItems("game1");
  assert.equal(items[0].priceAmount, 20);
});

test("purchaseGCoin: confirmation summary, then idempotent request with only id+key", async () => {
  let summary: PurchaseConfirmation | null = null;
  const { economy, calls } = client(async (s) => { summary = s; return true; });
  const result = await economy.purchaseGCoin("pkg10", "idem-key-1234");
  assert.equal(result.status, "completed");
  if (result.status === "completed") {
    assert.equal(result.gReceived, 1050);
    assert.equal(result.gvBalanceAfter, 40);
  }
  assert.deepEqual(summary, {
    kind: "g-coin", gameId: "game1", gvCost: 10, gReceived: 1050,
    exchangeRate: 100, gvBalanceBefore: 50, gvBalanceAfter: 40,
  });
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post?.path, "/api/games/game1/coin-purchase");
  assert.deepEqual(post?.body, { packageId: "pkg10", idempotencyKey: "idem-key-1234" });
});

test("player declines confirmation: no purchase request is sent", async () => {
  const { economy, calls } = client(async () => false);
  assert.deepEqual(await economy.purchaseGCoin("pkg10", "idem-key-1234"), { status: "declined" });
  assert.deepEqual(await economy.purchaseWithGV("pass1", "idem-key-5678"), { status: "declined" });
  assert.equal(calls.some((c) => c.method === "POST"), false);
});

test("purchaseWithGV buys GV-priced items, rejects G-priced items", async () => {
  const { economy, calls } = client(async () => true);
  const result = await economy.purchaseWithGV("pass1", "idem-key-5678");
  assert.equal(result.status, "completed");
  const post = calls.find((c) => c.method === "POST");
  assert.deepEqual(post?.body, { itemId: "pass1", idempotencyKey: "idem-key-5678" });
  await assert.rejects(
    () => economy.purchaseWithGV("sword1", "idem-key-9999"),
    SdkValidationError,
  );
});

test("scripts cannot pass custom price/rate/amount", async () => {
  const { economy, calls } = client(async () => true);
  // Object instead of id (smuggled price).
  await assert.rejects(
    () => economy.purchaseGCoin({ packageId: "pkg10", price: 1 } as never, "idem-key-1234"),
    SdkValidationError,
  );
  // Extra argument (smuggled rate).
  await assert.rejects(
    () => economy.purchaseGCoin("pkg10", "idem-key-1234", { exchangeRate: 99999 }),
    SdkValidationError,
  );
  await assert.rejects(
    () => economy.purchaseWithGV("pass1", "idem-key-1234", 1),
    SdkValidationError,
  );
  await assert.rejects(() => economy.getGVBalance({ userId: "other" }), SdkValidationError);
  assert.equal(calls.some((c) => c.method === "POST"), false);
});

test("invalid ids and idempotency keys are rejected before any request", async () => {
  const { economy, calls } = client(async () => true);
  await assert.rejects(() => economy.getGameBalance("../etc"), SdkValidationError);
  await assert.rejects(() => economy.purchaseGCoin("pkg10", "short"), SdkValidationError);
  await assert.rejects(() => economy.purchaseGCoin("pkg-unknown", "idem-key-1234"), SdkValidationError);
  assert.equal(calls.some((c) => c.method === "POST"), false);
});

test("invalid server responses are rejected (fractional/negative/huge rate)", async () => {
  const bad = (body: unknown) => ({
    ...BASE_ROUTES,
    "GET /api/economy/gv-wallet": { body },
  });
  await assert.rejects(
    () => client(async () => true, bad({ ok: true, wallet: { balance: 10.5 } })).economy.getGVBalance(),
    EconomyResponseError,
  );
  await assert.rejects(
    () => client(async () => true, bad({ ok: true, wallet: { balance: -5 } })).economy.getGVBalance(),
    EconomyResponseError,
  );
  const badRate = {
    ...BASE_ROUTES,
    "GET /api/games/game1/economy": { body: { ok: true, economy: { exchangeRate: 100001 } } },
  };
  await assert.rejects(
    () => client(async () => true, badRate).economy.getExchangeRate("game1"),
    EconomyResponseError,
  );
});

test("server errors surface as typed EconomyApiError", async () => {
  const routes = {
    ...BASE_ROUTES,
    "POST /api/games/game1/coin-purchase": {
      status: 402, body: { ok: false, error: "Insufficient GV Coin balance" },
    },
  };
  const { economy } = client(async () => true, routes);
  await assert.rejects(
    () => economy.purchaseGCoin("pkg10", "idem-key-1234"),
    (err: unknown) => err instanceof EconomyApiError && err.status === 402,
  );
});

test("script facade exposes no mint/modify/transfer surface", async () => {
  const { economy } = client(async () => true);
  const facade = economy.scriptFacade();
  assert.deepEqual(Object.keys(facade).sort(), [
    "getCoinPackages", "getExchangeRate", "getGVBalance", "getGameBalance",
    "getShopItems", "purchaseGCoin", "purchaseWithGV",
  ]);
  for (const forbidden of ["mint", "credit", "debit", "setBalance", "transfer", "addCoins"]) {
    assert.equal(forbidden in facade, false, `${forbidden} must not exist`);
  }
  assert.equal(Object.isFrozen(facade), true);
});

test("purchases require a bound game and a confirmation callback", () => {
  const { transport } = fakeTransport(BASE_ROUTES);
  const unbound = new EconomyClient({ transport, confirmPurchase: async () => true });
  return assert.rejects(
    () => unbound.purchaseGCoin("pkg10", "idem-key-1234"),
    SdkValidationError,
  ).then(() => {
    assert.throws(
      () => new EconomyClient({ transport, confirmPurchase: undefined as never }),
      SdkValidationError,
    );
  });
});
