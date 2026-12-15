import { test } from "node:test";
import assert from "node:assert/strict";
import {
  base32Encode, base32Decode, generateTotpSecret, otpauthUri,
  hotpCode, totpCode, verifyTotp,
  generateRecoveryCodes, hashRecoveryCodes, verifyRecoveryCode,
  consumeRecoveryCode,
} from "../src/mfa.ts";
import {
  validateFarmConfig, initialFarmState, farmPlotStatus, applyFarmAction,
  type FarmConfig,
} from "../src/farm-authority.ts";
import {
  verifyPackageClient, signaturePolicyDecision,
  verifyEd25519PackageSignature, ed25519PackageVerifier,
} from "../src/package-verify.ts";
import { sha256HexBytes, signPackageHash } from "../src/security-hardening.ts";
import { hashPassword, hashToken } from "../src/auth.ts";
import worker from "../src/index.ts";

// ---------------------------------------------------------------------------
// MFA: base32 + RFC 4226/6238 vectors
// ---------------------------------------------------------------------------

test("base32: RFC 4648 vectors, tolerant decode, invalid rejected", () => {
  const vectors: [string, string][] = [
    ["f", "MY"], ["fo", "MZXQ"], ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"], ["fooba", "MZXW6YTB"], ["foobar", "MZXW6YTBOI"],
  ];
  for (const [plain, encoded] of vectors) {
    assert.equal(base32Encode(new TextEncoder().encode(plain)), encoded);
    assert.deepEqual(base32Decode(encoded), new TextEncoder().encode(plain));
  }
  assert.deepEqual(base32Decode("mzxw6ytb oi======"),
    new TextEncoder().encode("foobar"));
  assert.equal(base32Decode("MZXW6YT!"), null);
  assert.equal(base32Decode("M"), null); // impossible length
  assert.equal(base32Decode(""), null);
  assert.equal(base32Decode(42), null);
});

// RFC 6238 Appendix B secret: ASCII "12345678901234567890".
const RFC_SECRET_B32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test("totp: RFC 6238 SHA-1 test vectors (8 digits)", async () => {
  const vectors: [number, string][] = [
    [59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"],
    [1234567890, "89005924"], [2000000000, "69279037"],
    [20000000000, "65353130"],
  ];
  for (const [sec, expected] of vectors) {
    assert.equal(
      await totpCode(RFC_SECRET_B32, sec * 1000, { digits: 8 }), expected,
      `T=${sec}`);
  }
  assert.equal(await totpCode(RFC_SECRET_B32, 59_000), "287082");
  assert.equal(await hotpCode(RFC_SECRET_B32, 1), "287082");
});

test("totp verify: ±1 window, counter returned, malformed fails closed", async () => {
  const t = 1_700_000_010_000; // mid-step
  const code = await totpCode(RFC_SECRET_B32, t);
  const now = await verifyTotp(RFC_SECRET_B32, code, t);
  assert.equal(now.ok, true);
  if (now.ok) {
    assert.equal(now.offset, 0);
    assert.equal(now.counter, Math.floor(t / 30_000));
  }
  const prevStep = await verifyTotp(RFC_SECRET_B32, code, t + 30_000);
  assert.deepEqual(prevStep.ok && prevStep.offset, -1);
  const nextStep = await verifyTotp(RFC_SECRET_B32, code, t - 30_000);
  assert.deepEqual(nextStep.ok && nextStep.offset, 1);
  assert.equal((await verifyTotp(RFC_SECRET_B32, code, t + 60_000)).ok, false);
  assert.equal((await verifyTotp(RFC_SECRET_B32, "12345", t)).ok, false);
  assert.equal((await verifyTotp(RFC_SECRET_B32, "abcdef", t)).ok, false);
  assert.equal((await verifyTotp(RFC_SECRET_B32, 287082, t)).ok, false);
  assert.equal((await verifyTotp("not!base32", code, t)).ok, false);
  // Spaces in the typed code are tolerated.
  assert.equal((await verifyTotp(
    RFC_SECRET_B32, `${code.slice(0, 3)} ${code.slice(3)}`, t)).ok, true);
});

test("secret generation + otpauth URI", () => {
  const a = generateTotpSecret();
  const b = generateTotpSecret();
  assert.notEqual(a, b);
  assert.match(a, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(a)?.length, 20);
  const uri = otpauthUri({ secret: a, account: "mehedi@example.com" });
  assert.ok(uri.startsWith("otpauth://totp/GameVerse:mehedi%40example.com?"));
  assert.ok(uri.includes(`secret=${a}`));
  assert.ok(uri.includes("issuer=GameVerse"));
  assert.ok(uri.includes("algorithm=SHA1"));
  assert.ok(uri.includes("digits=6"));
  assert.ok(uri.includes("period=30"));
});

test("recovery codes: hashed, single-use, format tolerant", async () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const hashes = await hashRecoveryCodes(codes);
  assert.ok(hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
  assert.ok(!hashes.join().includes(codes[0].replace(/-/g, "")));
  // Lowercase without separators still matches.
  assert.equal(await verifyRecoveryCode(
    codes[3].toLowerCase().replace(/-/g, ""), hashes), 3);
  assert.equal(await verifyRecoveryCode("AAAA-AAAA-AAAA", hashes), -1);
  assert.equal(await verifyRecoveryCode("short", hashes), -1);
  const consumed = await consumeRecoveryCode(codes[3], hashes);
  assert.equal(consumed.ok, true);
  if (consumed.ok) {
    assert.equal(consumed.remainingHashes.length, 9);
    // Reuse of the consumed code fails.
    assert.equal((await consumeRecoveryCode(
      codes[3], consumed.remainingHashes)).ok, false);
  }
});

// ---------------------------------------------------------------------------
// Farm authority
// ---------------------------------------------------------------------------

const FARM: FarmConfig = {
  startingCoins: 500,
  plotIds: ["p1", "p2"],
  crops: [
    { id: "carrot", seedPrice: 10, sellPrice: 18, growthSec: 180, yield: 3, unlockLevel: 1 },
    { id: "melon", seedPrice: 150, sellPrice: 400, growthSec: 960, yield: 2, unlockLevel: 5 },
  ],
};
const T0 = 1_700_000_000_000;

test("farm config validation: price table bounds", () => {
  assert.deepEqual(validateFarmConfig(FARM), []);
  const bad: [unknown, RegExp][] = [
    [{ ...FARM, startingCoins: -1 }, /startingCoins/],
    [{ ...FARM, plotIds: ["p1", "p1"] }, /duplicate plot/],
    [{ ...FARM, plotIds: [] }, /plotIds/],
    [{ ...FARM, crops: [] }, /crops/],
    [{ ...FARM, crops: [FARM.crops[0], FARM.crops[0]] }, /duplicate crop/],
    [{ ...FARM, crops: [{ ...FARM.crops[0], seedPrice: -1 }] }, /seedPrice/],
    [{ ...FARM, crops: [{ ...FARM.crops[0], sellPrice: 1.5 }] }, /sellPrice/],
    [{ ...FARM, crops: [{ ...FARM.crops[0], growthSec: 0 }] }, /growthSec/],
    [{ ...FARM, crops: [{ ...FARM.crops[0], yield: 0 }] }, /yield/],
    [{ ...FARM, crops: [{ ...FARM.crops[0], unlockLevel: 100 }] }, /unlockLevel/],
  ];
  for (const [cfg, re] of bad) {
    assert.ok(validateFarmConfig(cfg).some((p) => re.test(p)), String(re));
  }
});

test("farm: plant/water/harvest/sell happy path, server-time growth", () => {
  let state = initialFarmState(FARM);
  assert.equal(state.balance, 500);

  const planted = applyFarmAction(state, FARM,
    { type: "plant", plotId: "p1", cropId: "carrot", idempotencyKey: "plant-0001" }, T0);
  assert.equal(planted.ok, true);
  if (!planted.ok) return;
  assert.equal(planted.delta, -10);
  assert.equal(planted.balanceAfter, 490);
  assert.equal(state.balance, 500); // input state never mutated
  state = planted.state;
  const plot = state.plots.p1;
  assert.equal(plot.status, "growing");
  if (plot.status === "growing") {
    assert.equal(plot.readyAtMs, T0 + 180_000);
    assert.deepEqual(farmPlotStatus(plot, T0),
      { status: "growing", needsWater: true, remainingMs: 180_000 });
    assert.equal(farmPlotStatus(plot, T0 + 180_000).status, "ready");
  }

  // Harvest before watering / before ready is rejected, state unchanged.
  const dry = applyFarmAction(state, FARM,
    { type: "harvest", plotId: "p1", idempotencyKey: "harv-00001" }, T0 + 180_000);
  assert.deepEqual(!dry.ok && dry.code, "not_watered");

  const watered = applyFarmAction(state, FARM,
    { type: "water", plotId: "p1", idempotencyKey: "water-0001" }, T0 + 1_000);
  assert.equal(watered.ok, true);
  if (!watered.ok) return;
  state = watered.state;

  const early = applyFarmAction(state, FARM,
    { type: "harvest", plotId: "p1", idempotencyKey: "harv-00002" }, T0 + 179_999);
  assert.equal(early.ok, false);
  if (!early.ok) {
    assert.equal(early.code, "not_ready");
    assert.equal(early.readyAtMs, T0 + 180_000);
  }

  const harvested = applyFarmAction(state, FARM,
    { type: "harvest", plotId: "p1", idempotencyKey: "harv-00003" }, T0 + 180_000);
  assert.equal(harvested.ok, true);
  if (!harvested.ok) return;
  assert.equal(harvested.event.quantity, 3);
  state = harvested.state;
  assert.equal(state.inventory.carrot, 3);
  assert.equal(state.plots.p1.status, "empty");

  // Client-supplied price is ignored: server table says 18 each.
  const sold = applyFarmAction(state, FARM,
    { type: "sell", cropId: "carrot", quantity: 2, sellPrice: 999_999,
      idempotencyKey: "sell-00001" } as never, T0 + 181_000);
  assert.equal(sold.ok, true);
  if (!sold.ok) return;
  assert.equal(sold.delta, 36);
  assert.equal(sold.balanceAfter, 526);
  assert.equal(sold.state.inventory.carrot, 1);
});

test("farm: invalid transitions rejected, balance never negative", () => {
  let state = initialFarmState(FARM);
  const plant = applyFarmAction(state, FARM,
    { type: "plant", plotId: "p1", cropId: "carrot", idempotencyKey: "plant-1001" }, T0);
  assert.equal(plant.ok, true);
  if (!plant.ok) return;
  state = plant.state;

  const cases: [unknown, string][] = [
    [{ type: "plant", plotId: "p1", cropId: "carrot", idempotencyKey: "x-00000001" }, "plot_occupied"],
    [{ type: "plant", plotId: "nope", cropId: "carrot", idempotencyKey: "x-00000002" }, "unknown_plot"],
    [{ type: "plant", plotId: "p2", cropId: "nope", idempotencyKey: "x-00000003" }, "unknown_crop"],
    [{ type: "plant", plotId: "p2", cropId: "melon", idempotencyKey: "x-00000004" }, "crop_locked"],
    [{ type: "water", plotId: "p2", idempotencyKey: "x-00000005" }, "plot_empty"],
    [{ type: "harvest", plotId: "p2", idempotencyKey: "x-00000006" }, "plot_empty"],
    [{ type: "sell", cropId: "carrot", quantity: 1, idempotencyKey: "x-00000007" }, "insufficient_inventory"],
    [{ type: "sell", cropId: "carrot", quantity: 0, idempotencyKey: "x-00000008" }, "invalid_action"],
    [{ type: "sell", cropId: "carrot", quantity: 1.5, idempotencyKey: "x-00000009" }, "invalid_action"],
    [{ type: "sell", cropId: "carrot", quantity: 10_001, idempotencyKey: "x-00000010" }, "invalid_action"],
    [{ type: "steal", plotId: "p1", idempotencyKey: "x-00000011" }, "invalid_action"],
    [{ type: "water", plotId: "p1", idempotencyKey: "short" }, "invalid_action"],
  ];
  for (const [action, code] of cases) {
    const r = applyFarmAction(state, FARM, action, T0);
    assert.equal(r.ok, false, JSON.stringify(action));
    if (!r.ok) assert.equal(r.code, code, JSON.stringify(action));
  }
  assert.equal(state.balance, 490); // rejections changed nothing

  // Double watering rejected.
  const w1 = applyFarmAction(state, FARM,
    { type: "water", plotId: "p1", idempotencyKey: "water-1001" }, T0);
  assert.equal(w1.ok, true);
  if (!w1.ok) return;
  const w2 = applyFarmAction(w1.state, FARM,
    { type: "water", plotId: "p1", idempotencyKey: "water-1002" }, T0);
  assert.deepEqual(!w2.ok && w2.code, "already_watered");

  // Insufficient balance: cannot plant what you cannot afford.
  const poor = initialFarmState({ ...FARM, startingCoins: 5 });
  const r = applyFarmAction(poor, { ...FARM, startingCoins: 5 },
    { type: "plant", plotId: "p1", cropId: "carrot", idempotencyKey: "plant-1002" }, T0);
  assert.deepEqual(!r.ok && r.code, "insufficient_balance");
  assert.equal(poor.balance, 5);

  // Tampered persisted state is refused, not trusted.
  const tampered = { ...initialFarmState(FARM), balance: -50 };
  const t = applyFarmAction(tampered, FARM,
    { type: "water", plotId: "p1", idempotencyKey: "water-1003" }, T0);
  assert.deepEqual(!t.ok && t.code, "invalid_state");
});

test("farm: idempotency replay is a no-op, key reuse with new payload conflicts", () => {
  let state = initialFarmState(FARM);
  const action = { type: "plant", plotId: "p1", cropId: "carrot",
    idempotencyKey: "dupe-key-01" } as const;
  const first = applyFarmAction(state, FARM, action, T0);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  state = first.state;

  const replay = applyFarmAction(state, FARM, action, T0 + 5_000);
  assert.equal(replay.ok, true);
  if (replay.ok) {
    assert.equal(replay.replayed, true);
    assert.equal(replay.delta, 0);
    assert.equal(replay.balanceAfter, 490); // not charged twice
  }

  const conflict = applyFarmAction(state, FARM,
    { type: "plant", plotId: "p2", cropId: "carrot", idempotencyKey: "dupe-key-01" }, T0);
  assert.deepEqual(!conflict.ok && conflict.code, "idempotency_conflict");

  // A rejected action does not burn its key: retry after fixing state.
  const failedSell = applyFarmAction(state, FARM,
    { type: "sell", cropId: "carrot", quantity: 1, idempotencyKey: "retry-key-1" }, T0);
  assert.equal(failedSell.ok, false);
  const watered = applyFarmAction(state, FARM,
    { type: "water", plotId: "p1", idempotencyKey: "water-2001" }, T0);
  assert.equal(watered.ok, true);
  if (!watered.ok) return;
  const harvested = applyFarmAction(watered.state, FARM,
    { type: "harvest", plotId: "p1", idempotencyKey: "harv-20001" }, T0 + 180_000);
  assert.equal(harvested.ok, true);
  if (!harvested.ok) return;
  const retried = applyFarmAction(harvested.state, FARM,
    { type: "sell", cropId: "carrot", quantity: 1, idempotencyKey: "retry-key-1" },
    T0 + 181_000);
  assert.equal(retried.ok, true);
  // And replaying that sell cannot pay twice.
  if (retried.ok) {
    const dupeSell = applyFarmAction(retried.state, FARM,
      { type: "sell", cropId: "carrot", quantity: 1, idempotencyKey: "retry-key-1" },
      T0 + 182_000);
    assert.equal(dupeSell.ok && dupeSell.replayed, true);
    assert.equal(dupeSell.ok && dupeSell.balanceAfter, retried.balanceAfter);
  }
});

// ---------------------------------------------------------------------------
// Package verify contract
// ---------------------------------------------------------------------------

test("package verify: hash recompute + signature presence policy", async () => {
  const data = new TextEncoder().encode("scene-bytes-v1");
  const hash = await sha256HexBytes(data);
  const hmacSig = await signPackageHash("server-only-secret", hash);

  // Optional + missing signature: hash-only pass, status says so.
  let r = await verifyPackageClient(
    { data, expectedContentHash: hash, mode: "optional" });
  assert.deepEqual([r.ok, r.hashOk, r.signatureStatus], [true, true, "missing"]);

  // Required + missing: fail.
  r = await verifyPackageClient(
    { data, expectedContentHash: hash, mode: "required" });
  assert.deepEqual([r.ok, r.signatureStatus], [false, "missing"]);

  // HMAC signature present but client has no verifier (secret cannot
  // ship in the APK): optional passes hash-only, required fails.
  r = await verifyPackageClient(
    { data, expectedContentHash: hash, signature: hmacSig, mode: "optional" });
  assert.deepEqual([r.ok, r.signatureStatus], [true, "unverifiable"]);
  r = await verifyPackageClient(
    { data, expectedContentHash: hash, signature: hmacSig, mode: "required" });
  assert.deepEqual([r.ok, r.signatureStatus], [false, "unverifiable"]);

  // Malformed signature fails in both modes.
  for (const mode of ["optional", "required"] as const) {
    r = await verifyPackageClient(
      { data, expectedContentHash: hash, signature: "zzzz", mode });
    assert.deepEqual([r.ok, r.signatureStatus], [false, "malformed"]);
  }

  // Tampered bytes fail in both modes even with a signature present.
  for (const mode of ["optional", "required"] as const) {
    r = await verifyPackageClient({
      data: new TextEncoder().encode("scene-bytes-EVIL"),
      expectedContentHash: hash, signature: hmacSig, mode,
      signatureVerifier: async () => true,
    });
    assert.deepEqual([r.ok, r.hashOk], [false, false]);
  }

  // Present signature + verifier: must actually verify.
  r = await verifyPackageClient({
    data, expectedContentHash: hash, signature: hmacSig, mode: "required",
    signatureVerifier: async (h, s) => h === hash && s === hmacSig,
  });
  assert.deepEqual([r.ok, r.signatureStatus], [true, "verified"]);
  r = await verifyPackageClient({
    data, expectedContentHash: hash, signature: hmacSig, mode: "optional",
    signatureVerifier: async () => false,
  });
  assert.deepEqual([r.ok, r.signatureStatus], [false, "invalid"]);
  r = await verifyPackageClient({
    data, expectedContentHash: hash, signature: hmacSig, mode: "required",
    signatureVerifier: async () => { throw new Error("boom"); },
  });
  assert.deepEqual([r.ok, r.signatureStatus], [false, "invalid"]);

  // Sync pre-check policy agrees.
  assert.equal(signaturePolicyDecision(
    { mode: "required", signature: null, verifierAvailable: true }).allowed, false);
  assert.equal(signaturePolicyDecision(
    { mode: "optional", signature: null, verifierAvailable: false }).allowed, true);
});

test("package verify: Ed25519 asymmetric reference verifier", async () => {
  const data = "published-scene-json";
  const hash = await sha256HexBytes(data);
  const pair = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey));
  const pubHex = [...rawPub].map((b) => b.toString(16).padStart(2, "0")).join("");
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(hash)));
  const sigHex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");

  assert.equal(await verifyEd25519PackageSignature(pubHex, hash, sigHex), true);
  // Signature over a different hash, garbage inputs: fail closed.
  const otherHash = await sha256HexBytes("other");
  assert.equal(
    await verifyEd25519PackageSignature(pubHex, otherHash, sigHex), false);
  assert.equal(await verifyEd25519PackageSignature("zz", hash, sigHex), false);
  assert.equal(await verifyEd25519PackageSignature(pubHex, hash, "abcd"), false);
  assert.equal(await verifyEd25519PackageSignature(null, hash, sigHex), false);

  const r = await verifyPackageClient({
    data, expectedContentHash: hash, signature: sigHex, mode: "required",
    signatureVerifier: ed25519PackageVerifier(pubHex),
  });
  assert.deepEqual([r.ok, r.signatureStatus], [true, "verified"]);
});

// ---------------------------------------------------------------------------
// MFA endpoints + login enforcement (fake D1)
// ---------------------------------------------------------------------------

const PASSWORD = "Str0ngPassw0rd";

async function fakeEnv(opts: { mfaTableMissing?: boolean } = {}) {
  const user = {
    id: "user-1", email: "mehedi@example.com", username: "Mehedi",
    password_hash: await hashPassword(PASSWORD),
    character_type: "boy", developer_enabled: 1, is_admin: 0,
    suspended_at: null, created_at: "2026-12-15", avatar_url: null,
    display_name: null, bio: null,
    profile_display_name: null, profile_bio: null,
  };
  const sessions = new Map<string, string>(); // token_hash -> user_id
  const token = "session-token-0123456789abcdef";
  sessions.set(await hashToken(token), user.id);
  const mfa = new Map<string, Record<string, unknown>>();
  const loginAttempts: { email: string; success: number }[] = [];

  const stmt = (sql: string) => ({
    args: [] as unknown[],
    bind(...a: unknown[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("mfa_secrets")) {
        if (opts.mfaTableMissing) throw new Error("no such table: mfa_secrets");
        return mfa.get(a[0] as string) ?? null;
      }
      if (sql.includes("FROM sessions")) {
        return sessions.get(a[0] as string) === user.id ? { ...user } : null;
      }
      if (sql.includes("COUNT(*)") && sql.includes("login_attempts")) {
        return { n: loginAttempts.filter((x) => x.success === 0).length };
      }
      if (sql.includes("FROM users u")) {
        return a[0] === user.email ? { ...user } : null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async run() {
      const a = this.args;
      if (sql.includes("mfa_secrets") && opts.mfaTableMissing) {
        throw new Error("no such table: mfa_secrets");
      }
      if (sql.includes("INSERT INTO login_attempts")) {
        loginAttempts.push({ email: a[1] as string, success: a[3] as number });
      } else if (sql.includes("INSERT INTO sessions")) {
        sessions.set(a[0] as string, a[1] as string);
      } else if (sql.includes("INSERT INTO mfa_secrets")) {
        mfa.set(a[0] as string, {
          user_id: a[0], secret_base32: a[1], enabled: 0,
          recovery_code_hashes_json: a[2], last_used_counter: null,
        });
      } else if (sql.includes("UPDATE mfa_secrets SET enabled = 1")) {
        const row = mfa.get(a[1] as string)!;
        row.enabled = 1; row.last_used_counter = a[0];
      } else if (sql.includes("UPDATE mfa_secrets SET last_used_counter")) {
        mfa.get(a[1] as string)!.last_used_counter = a[0];
      } else if (sql.includes("UPDATE mfa_secrets SET recovery_code_hashes_json")) {
        mfa.get(a[1] as string)!.recovery_code_hashes_json = a[0];
      } else if (sql.includes("DELETE FROM mfa_secrets")) {
        mfa.delete(a[0] as string);
      } else if (sql.includes("INSERT INTO security_events")) {
        // best-effort audit sink
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true };
    },
    async all() { return { results: [] }; },
  });
  const env = {
    DB: {
      prepare: stmt,
      batch: async (stmts: { run: () => Promise<unknown> }[]) => {
        for (const s of stmts) await s.run();
      },
    },
  } as never;
  const post = async (path: string, bodyObj: unknown, withSession = true) => {
    const res = await worker.fetch(new Request(`https://api.example${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(withSession ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(bodyObj),
    }), env);
    return { status: res.status, data: await res.json() as Record<string, any> };
  };
  const login = (extra: Record<string, unknown> = {}) => post(
    "/api/auth/login",
    { email: user.email, password: PASSWORD, ...extra }, false);
  return { env, post, login, mfa, user };
}

test("mfa endpoints: enroll -> verify -> login enforced -> disable", async () => {
  const { post, login, mfa } = await fakeEnv();

  // No session / wrong password cannot enroll.
  assert.equal((await post("/api/auth/mfa/enroll",
    { password: PASSWORD }, false)).status, 401);
  assert.equal((await post("/api/auth/mfa/enroll",
    { password: "wrong-password" })).status, 401);

  // Login works normally before MFA exists.
  assert.equal((await login()).status, 200);

  const enroll = await post("/api/auth/mfa/enroll", { password: PASSWORD });
  assert.equal(enroll.status, 200);
  assert.equal(enroll.data.enabled, false);
  assert.match(enroll.data.secret, /^[A-Z2-7]{32}$/);
  assert.ok(enroll.data.otpauthUri.startsWith("otpauth://totp/GameVerse:Mehedi?"));
  assert.equal(enroll.data.recoveryCodes.length, 10);
  const secret = enroll.data.secret as string;
  const recoveryCodes = enroll.data.recoveryCodes as string[];
  // Only hashes stored, never plaintext recovery codes.
  assert.ok(!String(mfa.get("user-1")!.recovery_code_hashes_json)
    .includes(recoveryCodes[0].replace(/-/g, "")));

  // Pending enrollment does not affect login yet.
  assert.equal((await login()).status, 200);

  // Wrong code cannot enable; correct code enables.
  assert.equal((await post("/api/auth/mfa/verify",
    { password: PASSWORD, code: "000000" })).status, 401);
  const code = await totpCode(secret);
  const verify = await post("/api/auth/mfa/verify",
    { password: PASSWORD, code });
  assert.deepEqual([verify.status, verify.data.enabled], [200, true]);

  // Re-enroll while enabled is refused.
  assert.equal((await post("/api/auth/mfa/enroll",
    { password: PASSWORD })).status, 409);

  // Login now requires a fresh code: missing -> mfaRequired, wrong -> 401,
  // and the enrollment code itself is burned (replay guard).
  const noCode = await login();
  assert.deepEqual([noCode.status, noCode.data.mfaRequired], [401, true]);
  assert.equal((await login({ mfaCode: "000000" })).status, 401);
  assert.equal((await login({ mfaCode: code })).status, 401);

  // Recovery code logs in once, then is consumed.
  assert.equal((await login({ recoveryCode: recoveryCodes[0] })).status, 200);
  assert.equal((await login({ recoveryCode: recoveryCodes[0] })).status, 401);

  // Next-step TOTP code (within ±1 window, fresh counter) logs in.
  const nextCode = await totpCode(secret, Date.now() + 30_000);
  assert.equal((await login({ mfaCode: nextCode })).status, 200);

  // Disable needs password + a valid proof.
  assert.equal((await post("/api/auth/mfa/disable",
    { password: PASSWORD })).status, 401);
  assert.equal((await post("/api/auth/mfa/disable",
    { password: "wrong-password", recoveryCode: recoveryCodes[1] })).status, 401);
  const disable = await post("/api/auth/mfa/disable",
    { password: PASSWORD, recoveryCode: recoveryCodes[1] });
  assert.deepEqual([disable.status, disable.data.enabled], [200, false]);
  assert.equal(mfa.has("user-1"), false);

  // Back to password-only login; disabling again is an idempotent no-op.
  assert.equal((await login()).status, 200);
  assert.equal((await post("/api/auth/mfa/disable",
    { password: PASSWORD })).status, 200);
});

test("mfa pre-migration degrade: login unaffected, endpoints 503", async () => {
  const { post, login } = await fakeEnv({ mfaTableMissing: true });
  assert.equal((await login()).status, 200);
  assert.equal((await post("/api/auth/mfa/enroll",
    { password: PASSWORD })).status, 503);
  assert.equal((await post("/api/auth/mfa/verify",
    { password: PASSWORD, code: "123456" })).status, 503);
  assert.equal((await post("/api/auth/mfa/disable",
    { password: PASSWORD })).status, 503);
});
