import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveEmailConfig, resolveCaptchaConfig, emailCaptchaStatus,
  sendEmail, verifyCaptcha, buildTurnstileVerifyRequest,
  parseTurnstileVerifyResponse, generateAuthToken, parseAuthToken,
  hashAuthToken, evaluateAuthToken, consumeAuthToken,
  evaluateRateLimit, authRateLimitKey, hashedAuthRateLimitKey,
  type FetchLike,
} from "../src/email-captcha.ts";
import {
  initialFarmState, validateFarmState, applyFarmAction,
  generateDailyTasks, publicDailyTasks, claimDailyTask,
  buyDecoration, placeDecoration, removeDecoration,
  MAX_DAILY_TASK_REWARD, type FarmConfig, type FarmState,
} from "../src/farm-authority.ts";
import {
  extractAssetRefs, resolveAssetRefs, validateAssetDownloadRow,
  assetDownloadHeaders, assetR2Key, type GameAssetRow,
} from "../src/assets.ts";
import { sha256HexBytes } from "../src/security-hardening.ts";
import { hashToken } from "../src/auth.ts";
import worker from "../src/index.ts";

// ---------------------------------------------------------------------------
// Email + captcha: disabled by default, gating matrix
// ---------------------------------------------------------------------------

const emailEnv = {
  EMAIL_ENABLED: "true", EMAIL_PROVIDER: "owner-provider",
  EMAIL_API_KEY: "test-key", EMAIL_API_URL: "https://mail.example/send",
  EMAIL_FROM: "no-reply@example.com",
};
const captchaEnv = { CAPTCHA_ENABLED: "true", CAPTCHA_SECRET_KEY: "test-secret" };

test("email/captcha config: only exact 'true' + secret/config enables", () => {
  assert.equal(resolveEmailConfig({}).enabled, false);
  assert.equal(resolveEmailConfig({ ...emailEnv, EMAIL_ENABLED: "1" }).enabled, false);
  assert.equal(resolveEmailConfig({ ...emailEnv, EMAIL_ENABLED: "TRUE" }).enabled, false);
  assert.equal(resolveEmailConfig({ ...emailEnv, EMAIL_API_KEY: "" }).enabled, false);
  assert.equal(resolveEmailConfig({ ...emailEnv, EMAIL_PROVIDER: undefined }).enabled, false);
  assert.equal(resolveEmailConfig({ ...emailEnv, EMAIL_FROM: "nope" }).enabled, false);
  assert.equal(resolveEmailConfig({ ...emailEnv, EMAIL_API_URL: "http://x.example" }).enabled, false);
  assert.equal(resolveEmailConfig(emailEnv).enabled, true);

  assert.equal(resolveCaptchaConfig({}).enabled, false);
  assert.equal(resolveCaptchaConfig({ CAPTCHA_ENABLED: "true" }).enabled, false);
  assert.equal(resolveCaptchaConfig({ ...captchaEnv, CAPTCHA_ENABLED: "yes" }).enabled, false);
  assert.equal(resolveCaptchaConfig({ ...captchaEnv, CAPTCHA_PROVIDER: "other" }).enabled, false);
  assert.equal(resolveCaptchaConfig(captchaEnv).enabled, true);
  assert.equal(resolveCaptchaConfig({
    CAPTCHA_ENABLED: "true", TURNSTILE_SECRET_KEY: "s",
  }).enabled, true);

  // Status never leaks secrets.
  const status = emailCaptchaStatus({ ...emailEnv, ...captchaEnv });
  assert.deepEqual(status, {
    email: { enabled: true, provider: "owner-provider" },
    captcha: { enabled: true, provider: "turnstile" },
  });
  assert.ok(!JSON.stringify(status).includes("test-key"));
  assert.ok(!JSON.stringify(status).includes("test-secret"));
  assert.deepEqual(emailCaptchaStatus({}), {
    email: { enabled: false, provider: null },
    captcha: { enabled: false, provider: null },
  });
});

test("sendEmail: disabled is a no-op without network; enabled posts generic shape", async () => {
  let calls = 0;
  const fakeFetch: FetchLike = async (url, init) => {
    calls++;
    assert.equal(url, "https://mail.example/send");
    assert.equal(init.headers.authorization, "Bearer test-key");
    const body = JSON.parse(init.body);
    assert.deepEqual(Object.keys(body).sort(),
      ["from", "subject", "text", "to"]);
    return { ok: true, status: 202, json: async () => ({}) };
  };
  const msg = { to: "a@example.com", subject: "Hi", text: "hello" };
  const disabled = await sendEmail({}, msg, fakeFetch);
  assert.deepEqual([disabled.ok, !disabled.ok && disabled.disabled],
    [false, true]);
  assert.equal(calls, 0); // no network call while disabled

  assert.deepEqual(await sendEmail(emailEnv, msg, fakeFetch),
    { ok: true, provider: "owner-provider" });
  assert.equal(calls, 1);

  // Header injection / bad message rejected before any call.
  const bad = await sendEmail(emailEnv,
    { to: "a@example.com", subject: "x\r\nBcc: evil@example.com", text: "y" },
    fakeFetch);
  assert.equal(bad.ok, false);
  assert.equal(calls, 1);

  const failing: FetchLike = async () =>
    ({ ok: false, status: 500, json: async () => ({}) });
  const failed = await sendEmail(emailEnv, msg, failing);
  assert.deepEqual([failed.ok, !failed.ok && failed.disabled], [false, false]);
});

test("captcha: Turnstile builder/parser, disabled no-op, injectable verify", async () => {
  const req = buildTurnstileVerifyRequest("sekret", "tok123", "1.2.3.4");
  assert.equal(req.url,
    "https://challenges.cloudflare.com/turnstile/v0/siteverify");
  const params = new URLSearchParams(req.init.body);
  assert.equal(params.get("secret"), "sekret");
  assert.equal(params.get("response"), "tok123");
  assert.equal(params.get("remoteip"), "1.2.3.4");

  assert.equal(parseTurnstileVerifyResponse(
    { success: true, hostname: "example.com", action: "login" }).ok, true);
  assert.equal(parseTurnstileVerifyResponse(
    { success: true, hostname: "evil.example" }, "example.com").ok, false);
  const failed = parseTurnstileVerifyResponse(
    { success: false, "error-codes": ["invalid-input-response"] });
  assert.deepEqual([failed.ok, !failed.ok && failed.errorCodes],
    [false, ["invalid-input-response"]]);
  assert.equal(parseTurnstileVerifyResponse(null).ok, false);
  assert.equal(parseTurnstileVerifyResponse({ success: "true" }).ok, false);

  let calls = 0;
  const fakeFetch: FetchLike = async () => {
    calls++;
    return { ok: true, status: 200,
      json: async () => ({ success: true, hostname: "example.com" }) };
  };
  const disabled = await verifyCaptcha({}, "tok", { fetchFn: fakeFetch });
  assert.deepEqual([disabled.ok, !disabled.ok && disabled.disabled],
    [false, true]);
  assert.equal(calls, 0);
  assert.equal((await verifyCaptcha(captchaEnv, "tok",
    { fetchFn: fakeFetch })).ok, true);
  assert.equal((await verifyCaptcha(captchaEnv, "",
    { fetchFn: fakeFetch })).ok, false);
  const down: FetchLike = async () => { throw new Error("down"); };
  assert.equal((await verifyCaptcha(captchaEnv, "tok",
    { fetchFn: down })).ok, false);
});

test("auth tokens: hashed only, purpose-bound, expiring, single-use", async () => {
  const now = 1_700_000_000_000;
  const { token, record } = await generateAuthToken("password_reset", now);
  assert.match(token, /^gv1\.password_reset\.[0-9a-f]{64}$/);
  assert.equal(record.tokenHash, await hashAuthToken(token));
  assert.ok(!JSON.stringify(record).includes(token.split(".")[2]));
  assert.equal(record.expiresAtMs - now, 60 * 60 * 1000);
  assert.deepEqual(parseAuthToken(token), { purpose: "password_reset" });
  assert.equal(parseAuthToken("garbage"), null);

  assert.equal((await evaluateAuthToken(record, token, now + 1000)).ok, true);
  const expired = await evaluateAuthToken(record, token, record.expiresAtMs);
  assert.deepEqual([expired.ok, !expired.ok && expired.code],
    [false, "expired"]);
  const other = await generateAuthToken("email_verify", now);
  const wrongPurpose = await evaluateAuthToken(record, other.token, now);
  assert.deepEqual([wrongPurpose.ok, !wrongPurpose.ok && wrongPurpose.code],
    [false, "wrong_purpose"]);
  const mismatch = await evaluateAuthToken(record,
    `gv1.password_reset.${"0".repeat(64)}`, now);
  assert.deepEqual([mismatch.ok, !mismatch.ok && mismatch.code],
    [false, "mismatch"]);

  const consumed = await consumeAuthToken(record, token, now + 5);
  assert.equal(consumed.ok, true);
  if (consumed.ok) {
    assert.equal(consumed.record.usedAtMs, now + 5);
    const reuse = await consumeAuthToken(consumed.record, token, now + 6);
    assert.deepEqual([reuse.ok, !reuse.ok && reuse.code], [false, "used"]);
  }
});

test("rate-limit hooks: fixed window decision + hashed keys", async () => {
  const start = 1_000_000;
  assert.equal(evaluateRateLimit({ action: "passwordResetRequest",
    count: 4, windowStartMs: start, nowMs: start + 1000 }).allowed, true);
  const blocked = evaluateRateLimit({ action: "passwordResetRequest",
    count: 5, windowStartMs: start, nowMs: start + 1000 });
  assert.deepEqual([blocked.allowed, blocked.remaining], [false, 0]);
  assert.ok(blocked.retryAfterMs > 0);
  assert.equal(evaluateRateLimit({ action: "passwordResetRequest",
    count: 99, windowStartMs: start,
    nowMs: start + 60 * 60 * 1000 }).allowed, true);
  assert.equal(authRateLimitKey("captchaVerify", " 1.2.3.4 "),
    "captchaVerify:1.2.3.4");
  const hashed = await hashedAuthRateLimitKey(
    "passwordResetRequest", "a@example.com");
  assert.match(hashed, /^passwordResetRequest:[0-9a-f]{64}$/);
  assert.ok(!hashed.includes("a@example.com"));
});

// ---------------------------------------------------------------------------
// Farm daily tasks + decorations (pure)
// ---------------------------------------------------------------------------

const farmConfig: FarmConfig = {
  startingCoins: 500,
  plotIds: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"],
  crops: [
    { id: "carrot", seedPrice: 10, sellPrice: 18, growthSec: 60, yield: 3 },
    { id: "wheat", seedPrice: 5, sellPrice: 9, growthSec: 30, yield: 2 },
  ],
};
const DAY1 = Date.UTC(2026, 11, 15, 12, 0, 0);
const DAY2 = DAY1 + 24 * 60 * 60 * 1000;

test("daily tasks: deterministic per user+UTC date, capped rewards", () => {
  const a = generateDailyTasks("user-1", farmConfig, DAY1);
  const b = generateDailyTasks("user-1", farmConfig, DAY1 + 3600_000);
  assert.deepEqual(a, b); // same UTC day, same tasks
  assert.equal(a.length, 3);
  assert.equal(new Set(a.map((t) => t.kind)).size, 3);
  for (const t of a) {
    assert.ok(t.id.startsWith("daily:2026-12-15:"));
    assert.ok(t.reward >= 10 && t.reward <= MAX_DAILY_TASK_REWARD);
    assert.ok(t.target >= 2);
    if (t.kind !== "water") assert.ok(["carrot", "wheat"].includes(t.cropId!));
  }
  const nextDay = generateDailyTasks("user-1", farmConfig, DAY2);
  assert.ok(nextDay.every((t) => t.date === "2026-12-16"));
  assert.notDeepEqual(nextDay.map((t) => t.id), a.map((t) => t.id));
  // Even a scene with absurd sell prices cannot mint past the cap.
  const pricey: FarmConfig = { ...farmConfig, crops: [
    { id: "gold", seedPrice: 0, sellPrice: 1_000_000_000,
      growthSec: 60, yield: 1 }] };
  for (const t of generateDailyTasks("user-1", pricey, DAY1)) {
    assert.ok(t.reward <= MAX_DAILY_TASK_REWARD);
  }
});

test("daily tasks: progress from accepted actions, claim idempotent + once", () => {
  let state = initialFarmState(farmConfig);
  const tasks = generateDailyTasks("user-1", farmConfig, DAY1);
  // Complete every task by driving real actions where possible and
  // seeding counters for the rest through accepted-action equivalents:
  // plant + water on 8 plots covers plant/water targets (max 6).
  let n = 0;
  const key = () => `key-${String(++n).padStart(4, "0")}`;
  for (const plotId of farmConfig.plotIds) {
    const planted = applyFarmAction(state, farmConfig,
      { type: "plant", plotId, cropId: "carrot", idempotencyKey: key() }, DAY1);
    assert.equal(planted.ok, true);
    if (planted.ok) state = planted.state;
    const watered = applyFarmAction(state, farmConfig,
      { type: "water", plotId, idempotencyKey: key() }, DAY1);
    assert.equal(watered.ok, true);
    if (watered.ok) state = watered.state;
  }
  // Harvest after growth (server time), then sell.
  for (const plotId of farmConfig.plotIds) {
    const harvested = applyFarmAction(state, farmConfig,
      { type: "harvest", plotId, idempotencyKey: key() }, DAY1 + 61_000);
    assert.equal(harvested.ok, true);
    if (harvested.ok) state = harvested.state;
  }
  const sold = applyFarmAction(state, farmConfig,
    { type: "sell", cropId: "carrot", quantity: 8, idempotencyKey: key() },
    DAY1 + 62_000);
  assert.equal(sold.ok, true);
  if (sold.ok) state = sold.state;
  // Wheat tasks (if generated) get progress via a second planting round
  // is impossible (plots free again, so plant wheat too).
  for (const plotId of farmConfig.plotIds) {
    const planted = applyFarmAction(state, farmConfig,
      { type: "plant", plotId, cropId: "wheat", idempotencyKey: key() },
      DAY1 + 63_000);
    if (planted.ok) state = planted.state;
    const watered = applyFarmAction(state, farmConfig,
      { type: "water", plotId, idempotencyKey: key() }, DAY1 + 63_000);
    if (watered.ok) state = watered.state;
  }
  for (const plotId of farmConfig.plotIds) {
    const harvested = applyFarmAction(state, farmConfig,
      { type: "harvest", plotId, idempotencyKey: key() }, DAY1 + 94_000);
    if (harvested.ok) state = harvested.state;
  }
  const soldWheat = applyFarmAction(state, farmConfig,
    { type: "sell", cropId: "wheat", quantity: 8, idempotencyKey: key() },
    DAY1 + 95_000);
  if (soldWheat.ok) state = soldWheat.state;

  const view = publicDailyTasks(state, "user-1", farmConfig, DAY1 + 96_000);
  assert.ok(view.every((t) => t.complete), JSON.stringify(view));

  const task = tasks[0];
  const before = state.balance;
  const claim = { type: "claim_daily_task", taskId: task.id,
    idempotencyKey: "claim-0001", reward: 999_999 };
  const claimed = claimDailyTask(state, farmConfig, "user-1", claim,
    DAY1 + 96_000);
  assert.equal(claimed.ok, true);
  if (!claimed.ok) return;
  assert.equal(claimed.delta, task.reward); // server reward, not client's
  assert.equal(claimed.state.balance, before + task.reward);
  state = claimed.state;

  // Same key replay: no double pay. Different key: already claimed.
  const replay = claimDailyTask(state, farmConfig, "user-1", claim,
    DAY1 + 97_000);
  assert.deepEqual([replay.ok, replay.ok && replay.replayed,
    replay.ok && replay.state.balance], [true, true, state.balance]);
  const again = claimDailyTask(state, farmConfig, "user-1",
    { type: "claim_daily_task", taskId: task.id,
      idempotencyKey: "claim-0002" }, DAY1 + 97_000);
  assert.deepEqual([again.ok, !again.ok && again.code],
    [false, "already_claimed"]);
  // Yesterday's / foreign task ids are not claimable.
  const foreign = claimDailyTask(state, farmConfig, "user-2",
    { type: "claim_daily_task", taskId: task.id,
      idempotencyKey: "claim-0003" }, DAY1 + 97_000);
  assert.equal(foreign.ok, false);
  const stale = claimDailyTask(state, farmConfig, "user-1",
    { type: "claim_daily_task", taskId: task.id,
      idempotencyKey: "claim-0004" }, DAY2);
  assert.deepEqual([stale.ok, !stale.ok && stale.code],
    [false, "task_not_found"]);
});

test("daily tasks: incomplete claim rejected; old state_json still parses", () => {
  const fresh = initialFarmState(farmConfig);
  const task = generateDailyTasks("user-1", farmConfig, DAY1)[0];
  const early = claimDailyTask(fresh, farmConfig, "user-1",
    { type: "claim_daily_task", taskId: task.id,
      idempotencyKey: "claim-early" }, DAY1);
  assert.deepEqual([early.ok, !early.ok && early.code],
    [false, "task_not_complete"]);

  // Pre-daily/decorations state_json: no optional fields, still valid.
  const old = JSON.parse(JSON.stringify({
    balance: 123, level: 2,
    plots: { p1: { status: "empty" } },
    inventory: { carrot: 2 }, processed: {},
  })) as FarmState;
  assert.deepEqual(validateFarmState(old, farmConfig), []);
  const bought = buyDecoration(old, farmConfig,
    { type: "buy_decoration", decorationId: "stone-path",
      idempotencyKey: "buy-old-01" }, DAY1);
  assert.equal(bought.ok, true);
  if (bought.ok) {
    assert.equal(bought.state.balance, 123 - 80);
    assert.deepEqual(validateFarmState(bought.state, farmConfig), []);
  }
  // Corrupt optional fields are caught.
  const corrupt = { ...old, daily: { date: "x", planted: {}, watered: -1,
    harvested: {}, sold: {}, claimed: [] } } as unknown as FarmState;
  assert.ok(validateFarmState(corrupt, farmConfig).length > 0);
});

test("decorations: server prices, owned-only placement, bounds, overlap", () => {
  let state = initialFarmState(farmConfig); // 500 coins
  // Client price ignored; catalog price charged.
  const bought = buyDecoration(state, farmConfig,
    { type: "buy_decoration", decorationId: "lamp-post", price: 0,
      idempotencyKey: "buy-0001" }, DAY1);
  assert.equal(bought.ok, true);
  if (!bought.ok) return;
  assert.deepEqual([bought.delta, bought.state.balance], [-300, 200]);
  state = bought.state;
  // Replay does not double-charge.
  const replay = buyDecoration(state, farmConfig,
    { type: "buy_decoration", decorationId: "lamp-post",
      idempotencyKey: "buy-0001" }, DAY1);
  assert.deepEqual([replay.ok, replay.ok && replay.state.balance],
    [true, 200]);
  // Too expensive / unknown.
  const pricey = buyDecoration(state, farmConfig,
    { type: "buy_decoration", decorationId: "windmill",
      idempotencyKey: "buy-0002" }, DAY1);
  assert.deepEqual([pricey.ok, !pricey.ok && pricey.code],
    [false, "insufficient_balance"]);
  assert.equal(buyDecoration(state, farmConfig,
    { type: "buy_decoration", decorationId: "castle",
      idempotencyKey: "buy-0003" }, DAY1).ok, false);

  // Place the owned lamp; second copy is not owned.
  const placed = placeDecoration(state, farmConfig,
    { type: "place_decoration", decorationId: "lamp-post",
      instanceId: "lamp-1", x: 3, y: 4, rotation: 90,
      idempotencyKey: "place-001" }, DAY1);
  assert.equal(placed.ok, true);
  if (!placed.ok) return;
  state = placed.state;
  const unowned = placeDecoration(state, farmConfig,
    { type: "place_decoration", decorationId: "lamp-post",
      instanceId: "lamp-2", x: 5, y: 4, idempotencyKey: "place-002" }, DAY1);
  assert.deepEqual([unowned.ok, !unowned.ok && unowned.code],
    [false, "decoration_not_owned"]);
  const neverBought = placeDecoration(state, farmConfig,
    { type: "place_decoration", decorationId: "pond",
      instanceId: "pond-1", x: 1, y: 1, idempotencyKey: "place-003" }, DAY1);
  assert.deepEqual([neverBought.ok, !neverBought.ok && neverBought.code],
    [false, "decoration_not_owned"]);
  // Bounds + rotation (checked before ownership for the pond).
  const oob = placeDecoration(state, farmConfig,
    { type: "place_decoration", decorationId: "lamp-post",
      instanceId: "lamp-3", x: 64, y: 0, idempotencyKey: "place-004" }, DAY1);
  assert.deepEqual([oob.ok, !oob.ok && oob.code],
    [false, "placement_out_of_bounds"]);
  assert.equal(placeDecoration(state, farmConfig,
    { type: "place_decoration", decorationId: "lamp-post",
      instanceId: "lamp-4", x: 0, y: 0, rotation: 45,
      idempotencyKey: "place-005" }, DAY1).ok, false);
  // Buy a fence, try to overlap the lamp cell, then place + remove.
  const fence = buyDecoration(state, farmConfig,
    { type: "buy_decoration", decorationId: "wooden-fence",
      idempotencyKey: "buy-0004" }, DAY1);
  assert.equal(fence.ok, true);
  if (!fence.ok) return;
  state = fence.state;
  const overlap = placeDecoration(state, farmConfig,
    { type: "place_decoration", decorationId: "wooden-fence",
      instanceId: "fence-1", x: 3, y: 4, idempotencyKey: "place-006" }, DAY1);
  assert.deepEqual([overlap.ok, !overlap.ok && overlap.code],
    [false, "placement_occupied"]);
  const fencePlaced = placeDecoration(state, farmConfig,
    { type: "place_decoration", decorationId: "wooden-fence",
      instanceId: "fence-1", x: 3, y: 5, idempotencyKey: "place-007" }, DAY1);
  assert.equal(fencePlaced.ok, true);
  if (!fencePlaced.ok) return;
  state = fencePlaced.state;
  const removed = removeDecoration(state, farmConfig,
    { type: "remove_decoration", instanceId: "fence-1",
      idempotencyKey: "remove-01" }, DAY1);
  assert.equal(removed.ok, true);
  if (removed.ok) {
    assert.equal(removed.state.decorations?.placed.length, 1);
    assert.equal(removed.state.decorations?.owned["wooden-fence"], 1);
    assert.deepEqual(validateFarmState(removed.state, farmConfig), []);
  }
  assert.equal(state.balance >= 0, true);
});

// ---------------------------------------------------------------------------
// Asset references (pure)
// ---------------------------------------------------------------------------

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function assetRow(over: Partial<GameAssetRow> = {}): Promise<GameAssetRow> {
  const sha256 = await sha256HexBytes(PNG);
  return {
    id: "asset-1", game_id: "game-1", developer_id: "user-1",
    name: "textures/hero.png", kind: "texture", content_type: "image/png",
    size_bytes: PNG.length, sha256,
    r2_key: assetR2Key("game-1", sha256, "hero.png"),
    created_at: "2026-12-15", ...over,
  };
}

test("assetRefs: extract shapes, resolve own/foreign/unknown/mismatch", async () => {
  const row = await assetRow();
  const foreign = await assetRow({ id: "asset-2", game_id: "game-2",
    sha256: "a".repeat(64),
    r2_key: assetR2Key("game-2", "a".repeat(64), "hero.png") });

  assert.deepEqual(extractAssetRefs(null, null), { ok: true, refs: [] });
  assert.deepEqual(extractAssetRefs({ title: "x" }, {}),
    { ok: true, refs: [] });
  const extracted = extractAssetRefs(
    { assetRefs: [{ assetId: "asset-1", sha256: row.sha256 }] },
    { assetRefs: [{ sha256: row.sha256 }, { assetId: "asset-1",
      sha256: row.sha256 }] });
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;
  assert.equal(extracted.refs.length, 2); // deduped across manifest+scene

  const resolved = resolveAssetRefs(extracted.refs, [row, foreign], "game-1");
  assert.equal(resolved.ok, true);
  if (resolved.ok) {
    assert.equal(resolved.resolved[0].downloadUrl,
      "/api/games/game-1/assets/asset-1/download");
    assert.equal(resolved.resolved[0].sha256, row.sha256);
  }
  // Foreign asset (by id and by sha) rejected.
  for (const ref of [{ assetId: "asset-2", sha256: null, name: null },
                     { assetId: null, sha256: "a".repeat(64), name: null }]) {
    const r = resolveAssetRefs([ref], [row, foreign], "game-1");
    assert.deepEqual([r.ok, !r.ok && /different game/.test(r.reason)],
      [false, true]);
  }
  // Unknown + mismatched sha/name rejected.
  assert.equal(resolveAssetRefs(
    [{ assetId: "nope", sha256: null, name: null }], [row], "game-1").ok,
    false);
  assert.equal(resolveAssetRefs(
    [{ assetId: "asset-1", sha256: "b".repeat(64), name: null }],
    [row], "game-1").ok, false);
  assert.equal(resolveAssetRefs(
    [{ assetId: "asset-1", sha256: null, name: "other.png" }],
    [row], "game-1").ok, false);
  // Malformed refs.
  assert.equal(extractAssetRefs({ assetRefs: [{}] }, null).ok, false);
  assert.equal(extractAssetRefs(
    { assetRefs: [{ sha256: "xyz" }] }, null).ok, false);
  assert.equal(extractAssetRefs({ assetRefs: "asset-1" }, null).ok, false);
  assert.equal(extractAssetRefs(
    { assetRefs: Array(201).fill({ assetId: "a" }) }, null).ok, false);
});

test("asset download guards + headers", async () => {
  const row = await assetRow();
  assert.equal(validateAssetDownloadRow(row, "game-1"), null);
  assert.ok(validateAssetDownloadRow(row, "game-2"));
  assert.ok(validateAssetDownloadRow(
    { ...row, content_type: "text/html" }, "game-1"));
  assert.ok(validateAssetDownloadRow(
    { ...row, size_bytes: 3 * 1024 * 1024 }, "game-1"));
  assert.ok(validateAssetDownloadRow(
    { ...row, r2_key: "assets/game-2/x.png" }, "game-1"));
  const pub = assetDownloadHeaders(row, { publicRead: true });
  assert.equal(pub["x-content-sha256"], row.sha256);
  assert.equal(pub.etag, `"${row.sha256}"`);
  assert.match(pub["cache-control"], /immutable/);
  assert.match(assetDownloadHeaders(row, { publicRead: false })["cache-control"],
    /no-store/);
});

// ---------------------------------------------------------------------------
// Endpoints (fake D1 + fake R2)
// ---------------------------------------------------------------------------

const farmScene = {
  format: "3d", version: 4,
  spawn: { x: 0, y: 0, z: 0 },
  platforms: [{ x: 0, y: 0, z: 0, w: 10, d: 10, h: 1 }],
  checkpoints: [], finish: { x: 5, y: 0, z: 0, w: 2, d: 2, h: 2 },
  farming: {
    enabled: true, currencyName: "Farm Coins", startingCoins: 500,
    plots: [{ id: "p1", land: 0, x: 0, y: 0, z: 0, locked: false }],
    crops: [{ id: "carrot", seedPrice: 10, sellPrice: 18,
      growthSec: 60, yield: 3, unlockLevel: 1 }],
  },
};
const goodScene = {
  spawn: { x: 60, y: 360 },
  platforms: [{ x: 0, y: 420, w: 260, h: 24 }],
  checkpoints: [], finish: { x: 400, y: 300, w: 80, h: 120 },
  voidY: 700,
};

async function fakeEnv() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const versions = new Map<string, any>();
  const assets: GameAssetRow[] = [];
  const farmState = new Map<string, any>();
  const farmLedger: any[] = [];
  const r2 = new Map<string, Uint8Array>();

  const mkUser = async (id: string, username: string) => {
    users.set(id, { id, email: `${username}@example.com`, username,
      password_hash: "x", character_type: "boy", developer_enabled: 1,
      is_admin: 0, suspended_at: null, created_at: "2026-12-15",
      avatar_url: null, display_name: null, bio: null,
      profile_display_name: null, profile_bio: null });
    const token = `token-${id}`;
    sessions.set(await hashToken(token), id);
    return token;
  };
  const owner = await mkUser("user-1", "Mehedi");
  const other = await mkUser("user-2", "Other");

  games.set("game-1", { id: "game-1", developer_id: "user-1",
    title: "Farm", status: "published", current_version_id: "v1",
    max_players: 6 });
  versions.set("v1", { id: "v1", game_id: "game-1", version: "1.0.0",
    status: "published", manifest_json: JSON.stringify({ title: "Farm" }),
    scene_json: JSON.stringify(farmScene), content_hash: null,
    package_size: null, engine_version: null, min_runtime_version: null,
    offline_supported: 1, published_at: "2026-12-15" });
  games.set("game-2", { id: "game-2", developer_id: "user-1",
    title: "Draft Game", status: "draft", current_version_id: null,
    max_players: 20 });
  games.set("game-3", { id: "game-3", developer_id: "user-2",
    title: "Foreign", status: "published", current_version_id: null,
    max_players: 20 });

  const own = await assetRow();
  const foreign = await assetRow({ id: "asset-foreign", game_id: "game-3",
    developer_id: "user-2", sha256: "c".repeat(64),
    r2_key: assetR2Key("game-3", "c".repeat(64), "hero.png") });
  const draftAsset = await assetRow({ id: "asset-draft", game_id: "game-2",
    r2_key: assetR2Key("game-2", own.sha256, "hero.png") });
  assets.push(own, foreign, draftAsset);
  r2.set(own.r2_key, PNG);
  r2.set(draftAsset.r2_key, PNG);

  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0]);
        return uid ? { ...users.get(uid) } : null;
      }
      if (sql.includes("JOIN game_versions")) {
        const g = games.get(a[0]);
        if (!g || g.status !== "published") return null;
        const v = versions.get(g.current_version_id);
        if (!v || v.status !== "published") return null;
        return { id: g.id, scene_json: v.scene_json };
      }
      if (sql.includes("SELECT * FROM games WHERE id")) {
        return games.get(a[0]) ?? null;
      }
      if (sql.includes("FROM game_versions WHERE id")) {
        return versions.get(a[0]) ?? null;
      }
      if (sql.includes("FROM farm_state")) {
        return farmState.get(`${a[0]}:${a[1]}`) ?? null;
      }
      if (sql.includes("FROM farm_ledger")) {
        return farmLedger.find((r) => r.user_id === a[0]
          && r.game_id === a[1] && r.idempotency_key === a[2]) ?? null;
      }
      if (sql.includes("FROM game_assets WHERE id")) {
        return assets.find((r) => r.id === a[0] && r.game_id === a[1])
          ?? null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      if (sql.includes("FROM game_assets WHERE")) {
        // checkAssetRefs: id IN (...) OR sha256 IN (...)
        return { results: assets.filter((r) =>
          a.includes(r.id) || a.includes(r.sha256)) };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      let changes = 1;
      if (sql.startsWith("INSERT INTO game_versions")) {
        versions.set(a[0], { id: a[0], game_id: a[1], version: a[2],
          manifest_json: a[3], scene_json: a[4], status: "in_review",
          content_hash: a[5], package_size: a[6], offline_supported: a[9],
          published_at: null });
      } else if (sql.includes("status = 'superseded'")) {
        for (const v of versions.values()) {
          if (v.game_id === a[0] && v.status === "published"
            && v.id !== a[1]) v.status = "superseded";
        }
      } else if (sql.includes("SET status = 'published', published_at")) {
        versions.get(a[0]).status = "published";
      } else if (sql.startsWith("UPDATE games SET status = 'published'")) {
        const g = games.get(a[2]);
        g.status = "published"; g.current_version_id = a[0];
        if (a[1] != null) g.max_players = a[1];
      } else if (sql.includes("INSERT INTO farm_state")) {
        const k = `${a[0]}:${a[1]}`;
        if (farmState.has(k)) changes = 0;
        else farmState.set(k, { balance: a[2], level: a[3],
          state_json: a[4], version: 1 });
      } else if (sql.includes("UPDATE farm_state")) {
        const row = farmState.get(`${a[4]}:${a[5]}`);
        if (!row || row.version !== a[6]) changes = 0;
        else Object.assign(row, { balance: a[0], level: a[1],
          state_json: a[2], version: a[3] });
      } else if (sql.includes("INSERT INTO farm_ledger")) {
        const row = farmState.get(`${a[11]}:${a[12]}`);
        if (!row || row.version !== a[13] || row.state_json !== a[14]) {
          changes = 0;
        } else {
          farmLedger.push({ id: a[0], user_id: a[1], game_id: a[2],
            idempotency_key: a[3], action: a[4], delta: a[8],
            fingerprint: a[10] });
        }
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true, meta: { changes } };
    },
  });

  const env = {
    DB: { prepare: stmt,
      batch: async (stmts: any[]) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      } },
    PACKAGES: {
      put: async (key: string, bytes: Uint8Array) => { r2.set(key, bytes); },
      get: async (key: string) => {
        const bytes = r2.get(key);
        return bytes ? { size: bytes.length,
          arrayBuffer: async () => bytes.buffer.slice(
            bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
          : null;
      },
    },
  } as never;

  const call = async (method: string, path: string,
    opts: { token?: string; body?: unknown; headers?: Record<string, string> }
      = {}) => {
    const res = await worker.fetch(new Request(`https://api.example${path}`, {
      method,
      headers: { "content-type": "application/json",
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...opts.headers },
      ...(opts.body !== undefined
        ? { body: JSON.stringify(opts.body) } : {}),
    }), env);
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* binary */ }
    return { status: res.status, data, text, headers: res.headers };
  };
  return { env, call, owner, other, games, versions, assets, r2,
    farmLedger, own };
}

test("endpoints: email/captcha status honest, actions 503 while disabled", async () => {
  const { call, owner } = await fakeEnv();
  const status = await call("GET", "/api/auth/email-captcha/status");
  assert.deepEqual([status.status, status.data.email, status.data.captcha],
    [200, { enabled: false, provider: null },
     { enabled: false, provider: null }]);
  for (const [path, body] of [
    ["/api/auth/captcha/verify", { token: "x" }],
    ["/api/auth/email/verify-request", {}],
    ["/api/auth/email/verify", { token: "x" }],
    ["/api/auth/password-reset/request", { email: "a@example.com" }],
    ["/api/auth/password-reset/confirm",
      { token: "x", newPassword: "long-enough-password" }],
  ] as const) {
    const r = await call("POST", path, { token: owner, body });
    assert.deepEqual([r.status, r.data.disabled], [503, true], path);
  }
});

test("endpoints: farm daily-tasks + decorations through action route", async () => {
  const { call, owner, farmLedger } = await fakeEnv();
  const tasks = await call("GET",
    "/api/player/games/game-1/farm/daily-tasks", { token: owner });
  assert.equal(tasks.status, 200);
  assert.equal(tasks.data.dailyTasks.length, 3);
  assert.ok(tasks.data.dailyTasks.every((t: any) => t.claimed === false));

  const catalog = await call("GET",
    "/api/player/games/game-1/farm/decorations", { token: owner });
  assert.equal(catalog.status, 200);
  assert.ok(catalog.data.decorationCatalog
    .some((d: any) => d.id === "lamp-post" && d.price === 300));
  assert.deepEqual(catalog.data.decorations, { owned: {}, placed: [] });

  // Claim before completing: 409, nothing paid.
  const early = await call("POST", "/api/player/games/game-1/farm/action", {
    token: owner,
    body: { type: "claim_daily_task",
      taskId: tasks.data.dailyTasks[0].id, idempotencyKey: "claim-ep-01" },
  });
  assert.deepEqual([early.status, early.data.code],
    [409, "task_not_complete"]);

  // Buy + place a decoration; ledger records both new action types.
  const bought = await call("POST", "/api/player/games/game-1/farm/action", {
    token: owner,
    body: { type: "buy_decoration", decorationId: "stone-path",
      price: 0, idempotencyKey: "buy-ep-001" },
  });
  assert.deepEqual([bought.status, bought.data.delta,
    bought.data.state.balance], [200, -80, 420]);
  const placed = await call("POST", "/api/player/games/game-1/farm/action", {
    token: owner,
    body: { type: "place_decoration", decorationId: "stone-path",
      instanceId: "path-1", x: 1, y: 2, idempotencyKey: "place-ep-1" },
  });
  assert.equal(placed.status, 200);
  assert.equal(placed.data.state.decorations.placed.length, 1);
  assert.deepEqual(farmLedger.map((r) => r.action),
    ["buy_decoration", "place_decoration"]);
  // State view carries daily tasks + catalog additively.
  const state = await call("GET", "/api/player/games/game-1/farm/state",
    { token: owner });
  assert.equal(state.data.dailyTasks.length, 3);
  assert.ok(Array.isArray(state.data.decorationCatalog));
});

test("endpoints: asset download public/owner-only, hash headers, integrity", async () => {
  const { call, owner, other, r2, own } = await fakeEnv();
  // Published game: public read, exact bytes + hash header.
  const pub = await call("GET", "/api/games/game-1/assets/asset-1/download");
  assert.equal(pub.status, 200);
  assert.equal(pub.headers.get("x-content-sha256"), own.sha256);
  assert.equal(pub.headers.get("content-type"), "image/png");
  assert.match(pub.headers.get("cache-control") ?? "", /immutable/);
  // ETag revalidation.
  const etag = await call("GET", "/api/games/game-1/assets/asset-1/download",
    { headers: { "if-none-match": `"${own.sha256}"` } });
  assert.equal(etag.status, 304);
  // Foreign asset under this game id: 404. Unknown game: 404.
  assert.equal((await call("GET",
    "/api/games/game-1/assets/asset-foreign/download")).status, 404);
  assert.equal((await call("GET",
    "/api/games/nope/assets/asset-1/download")).status, 404);
  // Unpublished game: anonymous + non-owner 404, owner 200 private.
  assert.equal((await call("GET",
    "/api/games/game-2/assets/asset-draft/download")).status, 404);
  assert.equal((await call("GET",
    "/api/games/game-2/assets/asset-draft/download",
    { token: other })).status, 404);
  const ownerRead = await call("GET",
    "/api/games/game-2/assets/asset-draft/download", { token: owner });
  assert.equal(ownerRead.status, 200);
  assert.match(ownerRead.headers.get("cache-control") ?? "", /no-store/);
  // Corrupted stored bytes are never served.
  r2.set(own.r2_key, new Uint8Array(PNG.length).fill(7));
  const corrupt = await call("GET",
    "/api/games/game-1/assets/asset-1/download");
  assert.equal(corrupt.status, 502);
});

test("endpoints: deploy/publish validate assetRefs (own ok, foreign rejected)", async () => {
  const { call, owner, versions, own } = await fakeEnv();
  // Own ref by id+sha deploys and publishes; refs echoed resolved.
  const deployed = await call("POST",
    "/api/developer/games/game-2/versions", {
      token: owner,
      body: { version: "1.0.0", scene: goodScene,
        manifest: { title: "Draft Game",
          assetRefs: [{ assetId: "asset-draft", sha256: own.sha256 }] } },
    });
  // asset-draft belongs to game-2: ok.
  assert.equal(deployed.status, 201, JSON.stringify(deployed.data));
  assert.equal(deployed.data.version.assetRefs[0].downloadUrl,
    "/api/games/game-2/assets/asset-draft/download");
  const published = await call("POST",
    "/api/developer/games/game-2/publish", {
      token: owner, body: { versionId: deployed.data.version.id } });
  assert.equal(published.status, 200, JSON.stringify(published.data));
  assert.equal(published.data.assetRefs.length, 1);

  // Foreign ref (game-3's asset) rejected at deploy.
  const foreignDeploy = await call("POST",
    "/api/developer/games/game-2/versions", {
      token: owner,
      body: { version: "1.0.1", scene: goodScene,
        manifest: { title: "Draft Game",
          assetRefs: [{ assetId: "asset-foreign" }] } },
    });
  assert.equal(foreignDeploy.status, 400);
  assert.match(foreignDeploy.data.error, /different game/);
  // Unknown ref rejected; scene-level refs checked too.
  const unknownDeploy = await call("POST",
    "/api/developer/games/game-2/versions", {
      token: owner,
      body: { version: "1.0.2",
        scene: { ...goodScene, assetRefs: [{ sha256: "d".repeat(64) }] } },
    });
  assert.equal(unknownDeploy.status, 400);
  // No refs: existing deploy flow untouched.
  const plain = await call("POST", "/api/developer/games/game-2/versions", {
    token: owner, body: { version: "1.0.3", scene: goodScene } });
  assert.equal(plain.status, 201);
  assert.deepEqual(plain.data.version.assetRefs, []);
  // A version whose stored refs went foreign/unknown cannot publish:
  // simulate by tampering the stored manifest after deploy.
  const v = versions.get(plain.data.version.id);
  v.manifest_json = JSON.stringify({ title: "Draft Game",
    assetRefs: [{ assetId: "asset-foreign" }] });
  const blocked = await call("POST", "/api/developer/games/game-2/publish", {
    token: owner, body: { versionId: plain.data.version.id } });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /different game/);
});
