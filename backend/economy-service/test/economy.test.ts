import { test } from "node:test";
import assert from "node:assert/strict";
import { EconomyService, type Actor } from "../src/economy.ts";
import { FakeStore } from "./fake-store.ts";

const dev: Actor = { userId: "dev1", role: "developer" };
const otherDev: Actor = { userId: "dev2", role: "developer" };
const player: Actor = { userId: "player1", role: "player" };
const admin: Actor = { userId: "admin1", role: "admin" };

async function setup(config = {}) {
  const store = new FakeStore();
  store.seed("games", { id: "gameA", developer_id: "dev1", title: "Adventure World", status: "published" });
  store.seed("games", { id: "gameB", developer_id: "dev2", title: "Racer", status: "published" });
  const svc = new EconomyService(store, { eligibleValueMinorPerGv: 100, ...config });
  await svc.updateSettings(dev, "gameA", { coinName: "Adventure Coin", gCoinEnabled: true, directGvPurchasesEnabled: true });
  await svc.setExchangeRate(dev, "gameA", 100);
  const pkg = await svc.createCoinPackage(dev, "gameA", 10, 0);
  // Fund player via admin adjustment (ledger-backed).
  await svc.adminAdjustGv(admin, "player1", 100, "test funding", "fund-1");
  return { store, svc, pkg };
}

test("wallet creation and balance", async () => {
  const { svc } = await setup();
  assert.equal(await svc.gvBalance("player1"), 100);
  assert.equal(await svc.gvBalance("newuser"), 0);
  const ledger = await svc.gvTransactions("player1");
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].kind, "admin_adjustment");
});

test("exchange rate: validation, ownership, history, pending approval", async () => {
  const { svc } = await setup();
  await assert.rejects(svc.setExchangeRate(dev, "gameA", 0), /integer/);
  await assert.rejects(svc.setExchangeRate(dev, "gameA", -5), /integer/);
  await assert.rejects(svc.setExchangeRate(dev, "gameA", 1.5), /integer/);
  await assert.rejects(svc.setExchangeRate(dev, "gameA", 100001), /integer/);
  await assert.rejects(svc.setExchangeRate(otherDev, "gameA", 200), /Only the game's developer/);
  await svc.setExchangeRate(dev, "gameA", 250, "promo");
  const history = await svc.exchangeRateHistory("gameA");
  assert.equal(history.length, 2);
  assert.equal(history[1].previous_rate, 100);
  assert.equal(history[1].new_rate, 250);
  assert.equal(Number((await svc.getSettings("gameA"))!.exchange_rate), 250);

  const pending = await setup({ rateApprovalRequired: true });
  await pending.svc.setExchangeRate(dev, "gameA", 999);
  // Old rate stays active while approval is pending.
  assert.equal(Number((await pending.svc.getSettings("gameA"))!.exchange_rate), 100);
  const ph = await pending.svc.exchangeRateHistory("gameA");
  assert.equal(ph[ph.length - 1].status, "pending_approval");
});

test("conversion exact math: 10 GV at rate 100 = 1000 G, revenue attributed once", async () => {
  const { store, svc, pkg } = await setup();
  const order = await svc.convertGvToG(player, "gameA", String(pkg.id), "conv-1");
  assert.equal(order.gv_spent, 10);
  assert.equal(order.g_received, 1000);
  assert.equal(order.exchange_rate, 100);
  assert.equal(await svc.gvBalance("player1"), 90);
  assert.equal(Number((await svc.gameWallet("player1", "gameA")).balance), 1000);
  // Game B wallet untouched: G Coin is per-game.
  assert.equal(Number((await svc.gameWallet("player1", "gameB")).balance), 0);
  const earnings = await svc.earningsView(dev, "dev1");
  assert.equal(earnings.grossMinor, 1000); // 10 GV * 100 minor allocation
  assert.equal(earnings.netMinor, 1000);   // 100% to developer, no silent fee
  assert.equal(earnings.pendingMinor, 1000);
  assert.equal(store.rows("developer_earnings_ledger").length, 1);
});

test("rate change preserves past transactions and balances", async () => {
  const { svc, pkg } = await setup();
  const order = await svc.convertGvToG(player, "gameA", String(pkg.id), "conv-old");
  await svc.setExchangeRate(dev, "gameA", 500);
  assert.equal(order.exchange_rate, 100);
  assert.equal(order.g_received, 1000);
  assert.equal(Number((await svc.gameWallet("player1", "gameA")).balance), 1000);
  const order2 = await svc.convertGvToG(player, "gameA", String(pkg.id), "conv-new");
  assert.equal(order2.g_received, 5000);
});

test("insufficient balance, frozen wallet, disabled game rejected", async () => {
  const { svc, pkg } = await setup();
  const broke: Actor = { userId: "broke", role: "player" };
  await assert.rejects(svc.convertGvToG(broke, "gameA", String(pkg.id), "c-broke"), /Insufficient/);
  await svc.setWalletFrozen(admin, "player1", true, "investigation");
  await assert.rejects(svc.convertGvToG(player, "gameA", String(pkg.id), "c-frozen"), /frozen/);
  await svc.setWalletFrozen(admin, "player1", false, "cleared");
  await svc.updateSettings(dev, "gameA", { gCoinEnabled: false });
  await assert.rejects(svc.convertGvToG(player, "gameA", String(pkg.id), "c-disabled"), /not enabled/);
});

test("idempotent duplicate conversion does not double-debit", async () => {
  const { svc, pkg } = await setup();
  const a = await svc.convertGvToG(player, "gameA", String(pkg.id), "dup-1");
  const b = await svc.convertGvToG(player, "gameA", String(pkg.id), "dup-1");
  assert.equal(a.id, b.id);
  assert.equal(await svc.gvBalance("player1"), 90);
});

test("concurrent conversions cannot double-spend", async () => {
  const { svc } = await setup();
  const big = await svc.createCoinPackage(dev, "gameA", 60, 0);
  const results = await Promise.allSettled([
    svc.convertGvToG(player, "gameA", String(big.id), "race-1"),
    svc.convertGvToG(player, "gameA", String(big.id), "race-2"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.equal(await svc.gvBalance("player1"), 40);
});

test("rollback: failure mid-conversion leaves balances unchanged", async () => {
  const { store, svc, pkg } = await setup();
  store.failOnInsertTable = "game_purchase_orders";
  await assert.rejects(svc.convertGvToG(player, "gameA", String(pkg.id), "rb-1"), /simulated failure/);
  store.failOnInsertTable = null;
  assert.equal(await svc.gvBalance("player1"), 100);
  assert.equal(Number((await svc.gameWallet("player1", "gameA")).balance), 0);
  assert.equal(store.rows("developer_earnings_ledger").length, 0);
});

test("direct GV purchase: enabled/disabled, approval, limit, server price", async () => {
  const { svc } = await setup();
  const item = await svc.createShopItem(dev, "gameA", {
    name: "VIP Pass", priceCurrency: "GV", priceAmount: 25, purchaseLimit: 1,
  });
  await assert.rejects(svc.purchaseWithGv(player, "gameA", String(item.id), "buy-0"), /not available/);
  await assert.rejects(svc.approveShopItem(dev, String(item.id), true), /Only staff/);
  await svc.approveShopItem(admin, String(item.id), true);
  const order = await svc.purchaseWithGv(player, "gameA", String(item.id), "buy-1");
  assert.equal(order.gv_spent, 25);
  assert.equal(await svc.gvBalance("player1"), 75);
  await assert.rejects(svc.purchaseWithGv(player, "gameA", String(item.id), "buy-2"), /Purchase limit/);
  await svc.updateSettings(dev, "gameA", { directGvPurchasesEnabled: false });
  const item2 = await svc.createShopItem(dev, "gameA", { name: "Skin", priceCurrency: "GV", priceAmount: 5 });
  await svc.approveShopItem(admin, String(item2.id), true);
  await assert.rejects(svc.purchaseWithGv(player, "gameA", String(item2.id), "buy-3"), /not enabled/);
});

test("spending G Coin creates NO developer revenue (no double-counting)", async () => {
  const { store, svc, pkg } = await setup();
  await svc.convertGvToG(player, "gameA", String(pkg.id), "conv-spend");
  const before = store.rows("developer_earnings_ledger").length;
  await svc.spendGCoin(player, "gameA", 500, "sword", "spend-1");
  assert.equal(Number((await svc.gameWallet("player1", "gameA")).balance), 500);
  assert.equal(store.rows("developer_earnings_ledger").length, before);
  await assert.rejects(svc.spendGCoin(player, "gameB", 1, "x", "spend-2"), /Insufficient G/);
});

test("refund/chargeback adjustments reduce net earnings", async () => {
  const { svc, pkg } = await setup();
  await svc.convertGvToG(player, "gameA", String(pkg.id), "conv-ref");
  await svc.releaseEarnings(admin, "dev1", 1000);
  await svc.applyRevenueAdjustment(admin, "dev1", "gameA", "refund", 300, "order-x", "adj-1");
  await svc.applyRevenueAdjustment(admin, "dev1", "gameA", "chargeback", 200, "order-y", "adj-2");
  const earnings = await svc.earningsView(dev, "dev1");
  assert.equal(earnings.refundsMinor, 300);
  assert.equal(earnings.chargebacksMinor, 200);
  assert.equal(earnings.availableMinor, 500);
  await assert.rejects(svc.earningsView(otherDev, "dev1"), /only view their own/);
});

test("explicit platform fee only when configured", async () => {
  const { svc, pkg } = await setup({ platformFeeBps: 1000 }); // disclosed 10%
  await svc.convertGvToG(player, "gameA", String(pkg.id), "conv-fee");
  const earnings = await svc.earningsView(dev, "dev1");
  assert.equal(earnings.platformFeesMinor, 100);
  assert.equal(earnings.netMinor, 900);
});

test("payout flow: verified account, minimum, reserve, admin decisions, duplicates", async () => {
  const { svc, pkg } = await setup({ payoutMinMinor: 400 });
  await svc.convertGvToG(player, "gameA", String(pkg.id), "conv-pay");
  await svc.releaseEarnings(admin, "dev1", 1000);
  const unverified = await svc.addPayoutAccount(dev, "bank", "ref-1", false);
  await assert.rejects(svc.requestPayout(dev, String(unverified.id), 600, "po-0"), /verified/);
  const account = await svc.addPayoutAccount(dev, "bank", "ref-2", true);
  await assert.rejects(svc.requestPayout(dev, String(account.id), 100, "po-min"), /Minimum/);
  const payout = await svc.requestPayout(dev, String(account.id), 600, "po-1");
  const dup = await svc.requestPayout(dev, String(account.id), 600, "po-1");
  assert.equal(payout.id, dup.id);
  assert.equal((await svc.earningsView(dev, "dev1")).availableMinor, 400);
  await assert.rejects(svc.transitionPayout(dev, String(payout.id), "approved"), /Only admins/);
  await assert.rejects(svc.transitionPayout(admin, String(payout.id), "paid"), /cannot go/);
  await svc.transitionPayout(admin, String(payout.id), "under_review");
  await svc.transitionPayout(admin, String(payout.id), "approved");
  await svc.transitionPayout(admin, String(payout.id), "processing");
  const paid = await svc.transitionPayout(admin, String(payout.id), "paid");
  assert.equal(paid.status, "paid");
  const earnings = await svc.earningsView(dev, "dev1");
  assert.equal(earnings.withdrawnMinor, 600);
  // Rejected payout returns reserved funds.
  const p2 = await svc.requestPayout(dev, String(account.id), 400, "po-2");
  await svc.transitionPayout(admin, String(p2.id), "rejected", "suspicious");
  assert.equal((await svc.earningsView(dev, "dev1")).availableMinor, 400);
});

test("admin adjustment requires admin + reason; reconciliation detects mismatch", async () => {
  const { store, svc } = await setup();
  await assert.rejects(svc.adminAdjustGv(dev, "player1", 10, "gift", "adj-x"), /Only admins/);
  await assert.rejects(svc.adminAdjustGv(admin, "player1", 10, "", "adj-y"), /reason/);
  const ok = await svc.reconcileGvWallet("player1");
  assert.equal(ok.status, "ok");
  // Corrupt the balance directly (simulating a bug) — ledger disagrees.
  store.seed("gv_wallets", { user_id: "player1", balance: 9999, frozen: 0, updated_at: "" });
  const bad = await svc.reconcileGvWallet("player1");
  assert.equal(bad.status, "mismatch");
  assert.equal(bad.expected, 100);
  assert.equal(bad.actual, 9999);
});

test("velocity fraud flag: 11th rapid conversion rate-limited and flagged", async () => {
  const { store, svc, pkg } = await setup();
  await svc.adminAdjustGv(admin, "player1", 100, "more test funding", "fund-2");
  for (let i = 0; i < 10; i++) {
    await svc.convertGvToG(player, "gameA", String(pkg.id), `vel-${i}`);
  }
  await assert.rejects(svc.convertGvToG(player, "gameA", String(pkg.id), "vel-11"), /Too many/);
  assert.ok(store.rows("economy_fraud_flags").some((f) => f.flag_type === "velocity"));
});

test("own shop items + payout accounts listing and validation", async () => {
  const { svc } = await setup();
  const item = await svc.createShopItem(dev, "gameA", { name: "Hat", priceCurrency: "GV", priceAmount: 5 });
  assert.equal(item.approval_status, "pending");
  assert.equal((await svc.listOwnShopItems(dev, "gameA")).length, 1);
  await assert.rejects(svc.listOwnShopItems(otherDev, "gameA"), /Only the game's developer/);
  await assert.rejects(svc.createShopItem(dev, "gameA", { name: "", priceCurrency: "GV", priceAmount: 5 }), /name/);
  await assert.rejects(
    svc.createShopItem(dev, "gameA", { name: "X", priceCurrency: "USD" as never, priceAmount: 5 }), /GV or G/);
  const acct = await svc.addPayoutAccount(dev, "bank", "ref-9", false);
  assert.equal(acct.verified, 0);
  assert.equal((await svc.listPayoutAccounts(dev)).length, 1);
  assert.equal((await svc.listPayoutAccounts(otherDev)).length, 0);
  await assert.rejects(svc.addPayoutAccount(dev, "", "", false), /required/);
});
