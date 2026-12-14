import { test } from "node:test";
import assert from "node:assert/strict";
import { EconomyService, type Actor } from "../src/economy.ts";
import { PaymentService, TestProvider } from "../src/payments.ts";
import { FakeStore } from "./fake-store.ts";

const player: Actor = { userId: "player1", role: "player" };
const admin: Actor = { userId: "admin1", role: "admin" };

async function setup() {
  const store = new FakeStore();
  const economy = new EconomyService(store, { eligibleValueMinorPerGv: 100 });
  const provider = new TestProvider("test-secret");
  const payments = new PaymentService(store, economy, provider);
  const pkg = await payments.configurePackage(admin, {
    name: "Starter", gvAmount: 100, bonusAmount: 10,
    priceMinor: 499, currency: "USD", active: true,
  });
  return { store, economy, provider, payments, pkg };
}

async function webhook(payments: PaymentService, provider: TestProvider,
  event: Record<string, unknown>) {
  const raw = JSON.stringify(event);
  return payments.handleWebhook(raw, await provider.sign(raw));
}

test("GV purchase: credit only after verified paid webhook, duplicate is no-op", async () => {
  const { economy, provider, payments, pkg } = await setup();
  const order = await payments.createOrder(player, String(pkg.id), "order-1");
  assert.equal(order.status, "pending");
  assert.equal(await economy.gvBalance("player1"), 0); // not credited yet

  const event = {
    providerEventId: "evt-1", type: "paid",
    providerOrderId: String(order.provider_order_id), amountMinor: 499, currency: "USD",
  };
  const result = await webhook(payments, provider, event);
  assert.equal(result.gv_credited, 110); // 100 + 10 bonus
  assert.equal(await economy.gvBalance("player1"), 110);

  const dup = await webhook(payments, provider, event);
  assert.equal(dup.duplicate, 1);
  assert.equal(await economy.gvBalance("player1"), 110);
});

test("invalid webhook signature and amount mismatch rejected, no credit", async () => {
  const { economy, provider, payments, pkg } = await setup();
  const order = await payments.createOrder(player, String(pkg.id), "order-2");
  const raw = JSON.stringify({
    providerEventId: "evt-bad", type: "paid",
    providerOrderId: String(order.provider_order_id), amountMinor: 499, currency: "USD",
  });
  await assert.rejects(payments.handleWebhook(raw, "deadbeef"), /signature/);
  await assert.rejects(webhook(payments, provider, {
    providerEventId: "evt-mismatch", type: "paid",
    providerOrderId: String(order.provider_order_id), amountMinor: 1, currency: "USD",
  }), /does not match/);
  assert.equal(await economy.gvBalance("player1"), 0);
});

test("refund claws back GV; spent GV becomes flagged debt + freeze", async () => {
  const { store, economy, provider, payments, pkg } = await setup();
  const order = await payments.createOrder(player, String(pkg.id), "order-3");
  await webhook(payments, provider, {
    providerEventId: "evt-pay3", type: "paid",
    providerOrderId: String(order.provider_order_id), amountMinor: 499, currency: "USD",
  });
  assert.equal(await economy.gvBalance("player1"), 110);
  const refund = await webhook(payments, provider, {
    providerEventId: "evt-ref3", type: "refunded",
    providerOrderId: String(order.provider_order_id), amountMinor: 499, currency: "USD",
  });
  assert.equal(refund.gv_clawed_back, 110);
  assert.equal(await economy.gvBalance("player1"), 0);
  assert.equal(store.rows("gv_refunds").length, 1);

  // Chargeback after spending: debt flagged, wallet frozen.
  const order2 = await payments.createOrder(player, String(pkg.id), "order-4");
  await webhook(payments, provider, {
    providerEventId: "evt-pay4", type: "paid",
    providerOrderId: String(order2.provider_order_id), amountMinor: 499, currency: "USD",
  });
  await economy.adminAdjustGv(admin, "player1", -100, "spent in game", "spend-sim");
  const cb = await webhook(payments, provider, {
    providerEventId: "evt-cb4", type: "chargeback",
    providerOrderId: String(order2.provider_order_id), amountMinor: 499, currency: "USD",
  });
  assert.equal(cb.gv_clawed_back, 10);
  assert.equal(cb.debt, 100);
  assert.equal(await economy.gvBalance("player1"), 0);
  assert.ok(store.rows("economy_fraud_flags").some((f) => f.flag_type === "clawback_debt"));
  assert.equal(Number(store.rows("gv_wallets")[0].frozen), 1);
});

test("no provider configured: orders refused, nothing fabricated", async () => {
  const store = new FakeStore();
  const economy = new EconomyService(store);
  const payments = new PaymentService(store, economy, null);
  await assert.rejects(payments.createOrder(player, "any", "o-1"), /not configured/);
  await assert.rejects(payments.handleWebhook("{}", "x"), /not configured/);
});

test("only admins configure GV packages; client price/rate never accepted", async () => {
  const { payments } = await setup();
  await assert.rejects(payments.configurePackage(player, {
    name: "Free", gvAmount: 99999, priceMinor: 1, currency: "USD", active: true,
  }), /Only admins/);
});
