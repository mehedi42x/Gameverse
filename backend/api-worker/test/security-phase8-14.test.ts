import { test } from "node:test";
import assert from "node:assert/strict";
import worker, {
  validateDeployManifest, packageR2Key, packageSignature,
} from "../src/index.ts";
import { hashToken } from "../src/auth.ts";
import { RoomCore } from "../src/room.ts";
import {
  validatePackagePath, validatePackageFileList, validatePackageFileBytes,
  sniffFileType, verifyContentHash, verifyPackageSignature, signPackageHash,
  constantTimeEqual, scoreAntiCheatRisk, validateIdempotencyKey,
  idempotencyFingerprint, classifyIdempotency, canonicalStringify,
  reconcileLedger, reconcileTotals, sanitizeAuditDetail,
  buildRetentionPlan, retentionCutoff, RETENTION_PROTECTED_TABLES,
  normalizeSecurityEvent, scoreSecurityRisk,
} from "../src/security-hardening.ts";

// ---- Phase 8: package paths ------------------------------------------------

test("package path: valid paths normalise, traversal spellings rejected", () => {
  assert.deepEqual(validatePackagePath("textures/hero.png"),
    { ok: true, normalized: "textures/hero.png", kind: "texture" });
  assert.equal(validatePackagePath("./scenes/main.scene").ok, true);
  for (const bad of [
    "../secret.png", "a/../../b.png", "..\\windows.png", "a\\b.png",
    "/etc/passwd.png", "//server/share.png", "C:/game/hero.png",
    "https://evil.example/hero.png", "%2e%2e%2fsecret.png",
    "%252e%252e%252fsecret.png", "a/%2e%2e/b.png", "hero.png\u0000.exe",
    "a//b.png", "", "noextension", "folder/", "hero.png ", "a./b.png",
  ]) {
    assert.equal(validatePackagePath(bad).ok, false, JSON.stringify(bad));
  }
  for (const bad of [null, undefined, 42, {}, []]) {
    assert.equal(validatePackagePath(bad).ok, false, String(bad));
  }
});

test("package path: protected + code/executable types rejected", () => {
  for (const bad of ["characters/boy.glb", "engine/core.json", "protected/x.png",
    "boy.glb", "scripts/evil.js", "evil.exe", "mod.wasm", "pack.zip",
    "logic.c", "page.html", "unknown.xyz"]) {
    assert.equal(validatePackagePath(bad).ok, false, bad);
  }
  for (const good of ["models/tree.glb", "audio/theme.ogg", "data/levels.json",
    "scenes/main.scene", "textures/a.webp"]) {
    assert.equal(validatePackagePath(good).ok, true, good);
  }
});

test("package file list: duplicates, sizes, content-type, caps", () => {
  const ok = validatePackageFileList([
    { path: "a/hero.png", size: 100, contentType: "image/png" },
    "scenes/main.scene",
  ]);
  assert.equal(ok.ok, true); assert.equal(ok.totalBytes, 100);
  const dup = validatePackageFileList([{ path: "A.png" }, { path: "a.PNG" }]);
  assert.equal(dup.ok, false); assert.match(dup.problems.join(), /duplicate/);
  const bad = validatePackageFileList([
    { path: "../x.png" }, { path: "y.png", size: -1 },
    { path: "z.png", size: 10, contentType: "text/html" },
  ]);
  assert.equal(bad.ok, false); assert.ok(bad.problems.length >= 3);
  const huge = validatePackageFileList(
    [{ path: "a.png", size: 60 }, { path: "b.png", size: 60 }],
    { maxTotalBytes: 100 });
  assert.equal(huge.ok, false);
  assert.equal(validatePackageFileList("nope").ok, false);
  assert.equal(validatePackageFileList([{ path: "a.png" }, { path: "b.png" }],
    { maxFiles: 1 }).ok, false);
});

test("deploy manifest wiring: assets/scripts/entryScene validated", () => {
  assert.equal(validateDeployManifest(
    { assets: ["textures/a.png"], entryScene: "scenes/main.scene" }, "Game"), null);
  assert.match(validateDeployManifest({ assets: ["../evil.png"] }, "Game")!, /assets/);
  assert.match(validateDeployManifest({ scripts: ["evil.js"] }, "Game")!, /scripts/);
  assert.match(validateDeployManifest({ entryScene: "/etc/passwd" }, "Game")!, /entryScene/);
  assert.match(validateDeployManifest({ assets: "a.png" }, "Game")!, /array/);
});

test("packageR2Key cannot traverse", () => {
  assert.equal(packageR2Key("abc-123", "1.2.3"), "games/abc-123/1.2.3/package.json");
  const evil = packageR2Key("../../etc", "../1.0.0");
  assert.ok(!evil.includes("..//") && evil.split("/").length === 4, evil);
});

// ---- Phase 8: type sniffing + signatures -----------------------------------

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const MZ = new TextEncoder().encode("MZ\x90\x00evil");
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

test("sniff + file bytes: extension must match magic bytes", () => {
  assert.equal(sniffFileType(PNG), "png");
  assert.equal(sniffFileType(MZ), "executable");
  assert.equal(sniffFileType(ZIP), "zip");
  assert.equal(sniffFileType(new TextEncoder().encode(' {"a":1}')), "json");
  assert.equal(validatePackageFileBytes("hero.png", PNG, "image/png").ok, true);
  assert.equal(validatePackageFileBytes("hero.png", MZ).ok, false); // exe as png
  assert.equal(validatePackageFileBytes("hero.png", ZIP).ok, false);
  assert.equal(validatePackageFileBytes("hero.jpg", PNG).ok, false); // mismatch
  assert.equal(validatePackageFileBytes("hero.png", PNG, "text/html").ok, false);
  assert.equal(validatePackageFileBytes("scene.json",
    new TextEncoder().encode("{not json")).ok, false);
  assert.equal(validatePackageFileBytes("scene.json",
    new TextEncoder().encode('{"spawn":{}}')).ok, true);
  assert.equal(validatePackageFileBytes("a.png", new Uint8Array()).ok, false);
});

test("content hash + package signature verify (fail closed)", async () => {
  const hash = "a".repeat(64);
  assert.equal(await verifyContentHash("hello",
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"), true);
  assert.equal(await verifyContentHash("hello", hash), false);
  assert.equal(await verifyContentHash("hello", "not-a-hash"), false);
  const sig = await signPackageHash("s3cret", hash);
  assert.equal(await verifyPackageSignature("s3cret", hash, sig), true);
  assert.equal(await verifyPackageSignature("wrong", hash, sig), false);
  assert.equal(await verifyPackageSignature("s3cret", "b".repeat(64), sig), false);
  assert.equal(await verifyPackageSignature(undefined, hash, sig), false);
  assert.equal(await verifyPackageSignature("s3cret", hash, "zz"), false);
  // Same scheme the Worker serves in the package manifest.
  assert.equal(await packageSignature({ PACKAGE_SIGNING_SECRET: "s3cret" } as never, hash), sig);
  assert.equal(await packageSignature({} as never, hash), null);
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  assert.equal(constantTimeEqual("abc", "abcd"), false);
});

// ---- Phase 9: anti-cheat risk ----------------------------------------------

test("anti-cheat scoring: lag is low, sustained teleporting is critical", () => {
  const clean = scoreAntiCheatRisk({ violations: {}, acceptedMoves: 500 });
  assert.deepEqual([clean.score, clean.level, clean.action], [0, "low", "allow"]);
  const lag = scoreAntiCheatRisk({
    violations: { teleport_or_speed: 1 }, acceptedMoves: 1000, sessionSeconds: 600 });
  assert.ok(lag.score < 30 && lag.action !== "kick", JSON.stringify(lag));
  const cheat = scoreAntiCheatRisk({
    violations: { teleport_or_speed: 20, vertical_speed: 10, rate_limited: 30 },
    acceptedMoves: 10, sessionSeconds: 30 });
  assert.equal(cheat.level, "critical"); assert.equal(cheat.action, "kick");
  assert.ok(cheat.breakdown.teleport_or_speed > 0);
  // Garbage counts never inflate or crash the score.
  const junk = scoreAntiCheatRisk({ violations: { teleport_or_speed: NaN, x: -5 } as never });
  assert.equal(junk.score, 0);
});

test("RoomCore tracks violation reasons and exposes risk", () => {
  const room = new RoomCore(4);
  room.join("a", "A", "boy", 0, 0, 0, 1000);
  assert.ok(room.applyMove("a", { seq: 1, x: 0, y: 0, z: 0, rot: 0, state: 0 }, 1000).ok);
  let last;
  for (let i = 0; i < 12; i++) {
    last = room.applyMove("a",
      { seq: 2 + i, x: 500 + i, y: 0, z: 0, rot: 0, state: 0 }, 1100 + i * 100);
    assert.equal(last.ok, false);
  }
  if (last && !last.ok) {
    assert.ok(last.risk && last.risk.score >= 60, JSON.stringify(last.risk));
    assert.equal(room.riskFor("a", 3000)?.totalViolations, 12);
  }
  assert.equal(room.riskFor("ghost"), null);
  assert.equal(room.members.get("a")!.movesAccepted, 1);
});

// ---- Phase 10: idempotency + reconciliation --------------------------------

test("idempotency key validation + fingerprint binds payload", async () => {
  assert.equal(validateIdempotencyKey("order-12345678"), null);
  for (const bad of ["short", "has space in it", "", null, "x".repeat(201), "-leading"]) {
    assert.ok(validateIdempotencyKey(bad), String(bad));
  }
  const a = await idempotencyFingerprint("u1", "spend", { amount: 5, item: "x" });
  const reordered = await idempotencyFingerprint("u1", "spend", { item: "x", amount: 5 });
  const different = await idempotencyFingerprint("u1", "spend", { amount: 6, item: "x" });
  assert.equal(a, reordered); assert.notEqual(a, different);
  assert.equal(canonicalStringify({ b: [1, { d: 2, c: 3 }], a: 1 }),
    '{"a":1,"b":[1,{"c":3,"d":2}]}');
  assert.throws(() => canonicalStringify({ amount: Infinity }));
});

test("classifyIdempotency: new / replay / conflict", async () => {
  const fp = await idempotencyFingerprint("u1", "spend", { amount: 5 });
  const fp2 = await idempotencyFingerprint("u1", "spend", { amount: 9 });
  const existing = { key: "k", user_id: "u1", operation: "spend", fingerprint: fp };
  assert.equal(classifyIdempotency(null,
    { actorId: "u1", operation: "spend", fingerprint: fp }).decision, "new");
  assert.equal(classifyIdempotency(existing,
    { actorId: "u1", operation: "spend", fingerprint: fp }).decision, "replay");
  // Same key, different amount = conflict, never a silent replay.
  assert.equal(classifyIdempotency(existing,
    { actorId: "u1", operation: "spend", fingerprint: fp2 }).decision, "conflict");
  assert.equal(classifyIdempotency(existing,
    { actorId: "u2", operation: "spend", fingerprint: fp }).decision, "conflict");
  assert.equal(classifyIdempotency(existing,
    { actorId: "u1", operation: "refund", fingerprint: fp }).decision, "conflict");
  // Legacy row without fingerprint replays on actor+operation.
  assert.equal(classifyIdempotency({ key: "k", user_id: "u1", operation: "spend" },
    { actorId: "u1", operation: "spend", fingerprint: fp }).decision, "replay");
});

test("reconcileLedger: chain, duplicates, negative, mismatch", () => {
  const good = reconcileLedger([
    { amount: 100, balance_after: 100, idempotency_key: "a" },
    { amount: -30, balance_after: 70, idempotency_key: "b" },
  ], 70);
  assert.deepEqual([good.ok, good.expected, good.difference], [true, 70, 0]);
  const bad = reconcileLedger([
    { amount: 100, balance_after: 999, idempotency_key: "a" },
    { amount: -150, idempotency_key: "a" },
    { amount: 1.5 },
  ], 5);
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((i) => i.includes("balance_after")));
  assert.ok(bad.issues.some((i) => i.includes("duplicate")));
  assert.ok(bad.issues.some((i) => i.includes("negative")));
  assert.ok(bad.issues.some((i) => i.includes("not an integer")));
  assert.deepEqual(reconcileTotals(100, 90),
    { ok: false, expected: 100, actual: 90, difference: -10 });
});

// ---- Phase 11: audit + retention -------------------------------------------

test("sanitizeAuditDetail redacts secrets and caps length", () => {
  const out = sanitizeAuditDetail(
    "login token=abc123 password: hunter2 Bearer xyz.123 gv_session=deadbeef ok");
  assert.ok(!out.includes("abc123") && !out.includes("hunter2")
    && !out.includes("xyz.123") && !out.includes("deadbeef"), out);
  assert.ok(out.includes("[redacted]"));
  assert.equal(sanitizeAuditDetail("x".repeat(900)).length, 500);
  assert.equal(sanitizeAuditDetail(null), "");
});

test("retention plan: allowlisted deletes only, ledgers protected", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  assert.equal(retentionCutoff(90, now), "2026-09-16 12:00:00");
  assert.equal(retentionCutoff(0, now), "2026-12-15 12:00:00");
  const plan = buildRetentionPlan(now);
  const tables = plan.statements.map((s) => s.table);
  for (const t of RETENTION_PROTECTED_TABLES) {
    assert.ok(!tables.includes(t), `${t} must never be retention-deleted`);
  }
  for (const st of plan.statements) {
    assert.match(st.sql, /^DELETE FROM [a-z_]+ WHERE [a-z_]+ < \?/);
    assert.equal(st.params.length, 1);
    assert.match(st.cutoff, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  }
  const events = plan.statements.find((s) => s.table === "security_events")!;
  assert.match(events.sql, /severity != 'critical'/);
});

// ---- Phase 14: security events + risk --------------------------------------

test("normalizeSecurityEvent validates enums and sanitises", () => {
  const e = normalizeSecurityEvent({ category: "package", severity: "high",
    action: "package.rejected", actorId: "u1", detail: "token=abc traversal" });
  assert.equal(e?.category, "package");
  assert.ok(!e!.detail.includes("abc"));
  assert.equal(normalizeSecurityEvent({ category: "nope", action: "x.y" }), null);
  assert.equal(normalizeSecurityEvent(
    { category: "auth", severity: "extreme", action: "x.y" }), null);
  assert.equal(normalizeSecurityEvent({ category: "auth", action: "BAD ACTION!" }), null);
});

test("scoreSecurityRisk decays old events, folds in fraud/mismatch", () => {
  const now = Date.parse("2026-12-15T00:00:00Z");
  const fresh = scoreSecurityRisk({ now, events: [
    { severity: "critical", created_at: "2026-12-15 00:00:00" }] });
  const old = scoreSecurityRisk({ now, events: [
    { severity: "critical", created_at: "2026-11-15 00:00:00" }] });
  assert.ok(fresh.score > old.score, `${fresh.score} vs ${old.score}`);
  const bad = scoreSecurityRisk({ now, events: [], openFraudFlags: 3,
    blockedCodeScans: 2, ledgerMismatch: true });
  assert.ok(bad.score >= 60 && bad.level !== "low", JSON.stringify(bad));
  assert.equal(scoreSecurityRisk({ now, events: [] }).score, 0);
});

// ---- Phase 14: admin endpoints ----------------------------------------------

function adminDb(opts: { securityTable?: boolean } = {}) {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const events: any[] = [
    { id: "e1", category: "code_scan", severity: "high", action: "clogic.blocked",
      actor_id: "u2", target_type: "game", target_id: "g1", detail: "system_call",
      created_at: "2026-12-15 00:00:00" },
    { id: "e2", category: "auth", severity: "low", action: "auth.failed",
      actor_id: null, target_type: null, target_id: null, detail: "",
      created_at: "2026-12-14 00:00:00" },
  ];
  const audit: any[] = [];
  const deleted: string[] = [];
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("FROM code_scans")) return { n: 2 };
      if (sql.includes("economy_fraud_flags")) return { n: 1 };
      if (sql.includes("gv_wallets")) return { wallets: 90, ledger: 100 };
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      if (sql.includes("FROM security_events")) {
        if (opts.securityTable === false) throw new Error("no such table");
        let rows = events;
        if (a[0]) rows = rows.filter((e) => e.severity === a[0]);
        if (a[2]) rows = rows.filter((e) => e.category === a[2]);
        return { results: rows.slice(0, a[4] ?? 100) };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      if (sql.startsWith("DELETE FROM")) { deleted.push(sql); return { success: true }; }
      if (sql.startsWith("INSERT INTO audit_logs")) {
        audit.push({ actor_id: a[1], action: a[2], detail: a[5] });
        return { success: true };
      }
      if (sql.startsWith("INSERT INTO security_events")) {
        events.push({ id: a[0], category: a[1], severity: a[2], action: a[3],
          actor_id: a[4], target_type: a[5], target_id: a[6], detail: a[7],
          created_at: "2026-12-15 01:00:00" });
        return { success: true };
      }
      throw new Error("unhandled run: " + sql);
    },
  });
  return { users, sessions, events, audit, deleted,
    prepare: (sql: string) => stmt(sql),
    batch: async (ss: any[]) => { for (const s of ss) await s.run(); } };
}

async function adminSetup(opts: { securityTable?: boolean } = {}) {
  const db = adminDb(opts);
  const mk = async (id: string, isAdmin: number) => {
    db.users.set(id, { id, email: `${id}@x.com`, username: id, password_hash: "x",
      character_type: "boy", developer_enabled: 0, is_admin: isAdmin,
      suspended_at: null, created_at: "now" });
    const token = `token-${id}`;
    db.sessions.set(await hashToken(token), id);
    return token;
  };
  const admin = await mk("admin1", 1);
  const player = await mk("player1", 0);
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`https://api.example${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
        "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { DB: db } as never);
    return { status: res.status, data: await res.json() as any };
  };
  return { db, admin, player, call };
}

test("admin security events: auth, filters, validation", async () => {
  const { admin, player, call } = await adminSetup();
  assert.equal((await call("GET", "/api/admin/security/events")).status, 401);
  assert.equal((await call("GET", "/api/admin/security/events", player)).status, 403);
  const all = await call("GET", "/api/admin/security/events", admin);
  assert.equal(all.status, 200); assert.equal(all.data.events.length, 2);
  const high = await call("GET", "/api/admin/security/events?severity=high", admin);
  assert.equal(high.data.events.length, 1);
  assert.equal((await call("GET",
    "/api/admin/security/events?severity=extreme", admin)).status, 400);
  assert.equal((await call("GET",
    "/api/admin/security/events?category=nope", admin)).status, 400);
});

test("admin security events degrade pre-migration (no 500)", async () => {
  const { admin, call } = await adminSetup({ securityTable: false });
  const r = await call("GET", "/api/admin/security/events", admin);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.events, []);
  assert.deepEqual(r.data.unavailable, ["security_events"]);
});

test("admin security risk folds events, scans, fraud, reconciliation", async () => {
  const { admin, player, call } = await adminSetup();
  assert.equal((await call("GET", "/api/admin/security/risk", player)).status, 403);
  const r = await call("GET", "/api/admin/security/risk", admin);
  assert.equal(r.status, 200);
  assert.equal(r.data.blockedCodeScans, 2);
  assert.equal(r.data.openFraudFlags, 1);
  assert.deepEqual(r.data.reconciliation,
    { ok: false, expected: 100, actual: 90, difference: -10 });
  assert.ok(r.data.risk.score >= 60, JSON.stringify(r.data.risk));
  assert.deepEqual(r.data.unavailable, []);
});

test("admin retention: dry-run by default, confirm executes allowlist only", async () => {
  const { db, admin, player, call } = await adminSetup();
  assert.equal((await call("GET", "/api/admin/security/retention", player)).status, 403);
  const plan = await call("GET", "/api/admin/security/retention", admin);
  assert.equal(plan.data.dryRun, true);
  assert.ok(plan.data.protectedTables.includes("gv_coin_ledger"));
  assert.equal(db.deleted.length, 0);

  const dry = await call("POST", "/api/admin/security/retention", admin, {});
  assert.equal(dry.data.dryRun, true); assert.equal(db.deleted.length, 0);

  const run = await call("POST", "/api/admin/security/retention", admin,
    { confirm: "DELETE_EXPIRED" });
  assert.equal(run.data.dryRun, false);
  assert.ok(db.deleted.length >= 8);
  for (const sql of db.deleted) {
    assert.ok(!/gv_coin_ledger|game_coin_ledger|economy_/.test(sql), sql);
  }
  assert.ok(db.audit.some((a) => a.action === "admin.security.retention"));
  assert.ok(db.events.some((e) => e.action === "admin.security.retention"));
});
