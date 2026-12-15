import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractFarmConfig, farmActionFingerprint, publicFarmState,
  initialFarmState,
} from "../src/farm-authority.ts";
import {
  normalizeNotification, parsePagination, publicNotification,
} from "../src/notifications.ts";
import {
  validateAssetUpload, decodeBase64Asset, assetR2Key, MAX_ASSET_BYTES,
} from "../src/assets.ts";
import {
  signEd25519PackageHash, verifyEd25519PackageSignature,
  normalizeEd25519PublicKeyHex,
} from "../src/package-verify.ts";
import { sha256HexBytes } from "../src/security-hardening.ts";
import { hashToken } from "../src/auth.ts";
import worker, { createNotification, signedManifest } from "../src/index.ts";

// ---------------------------------------------------------------------------
// Farm config extraction from the published scene
// ---------------------------------------------------------------------------

const farmScene = {
  format: "3d", version: 4,
  farming: {
    enabled: true, currencyName: "Farm Coins", startingCoins: 500,
    multiplayer: { enabled: true, maxPlayers: 6, lands: 2, plotsPerLand: 3 },
    shop: { x: 0, y: 0, z: 0 }, market: { x: 1, y: 0, z: 0 },
    plots: [
      { id: "land0-plot-1", localId: "plot-1", land: 0, x: 0, y: 0, z: 0, locked: false },
      { id: "land0-plot-2", localId: "plot-2", land: 0, x: 1, y: 0, z: 0, locked: true, price: 100 },
      { id: "land1-plot-1", localId: "plot-1", land: 1, x: 2, y: 0, z: 0, locked: false },
    ],
    crops: [
      { id: "carrot", name: "Carrot", seedPrice: 10, sellPrice: 18,
        growthSec: 180, yield: 3, color: "#f97316", unlockLevel: 1 },
    ],
  },
};

test("farm config: template land only, locked plot is a purchasable group", () => {
  const r = extractFarmConfig(farmScene);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.extracted.config.plotIds, ["land0-plot-1"]);
  // Locked plot with a price but no group: one-plot group at scene
  // price (client save flow buys it singly), not excluded/unknown.
  assert.deepEqual(r.extracted.config.plotGroups,
    [{ group: 0, price: 100, plotIds: ["land0-plot-2"] }]);
  assert.equal(r.extracted.config.startingCoins, 500);
  assert.equal(r.extracted.currencyName, "Farm Coins");
  assert.deepEqual(r.extracted.config.crops, [{
    id: "carrot", seedPrice: 10, sellPrice: 18, growthSec: 180,
    yield: 3, unlockLevel: 1,
  }]);
  // scene_json string form works too.
  assert.equal(extractFarmConfig(JSON.stringify(farmScene)).ok, true);
});

test("farm config: disabled/absent farming and invalid blocks rejected", () => {
  assert.deepEqual(
    extractFarmConfig({ farming: { enabled: false } }),
    { ok: false, code: "farming_disabled",
      reason: "Farming is not enabled for this game" });
  assert.equal(extractFarmConfig({}).ok, false);
  assert.equal(extractFarmConfig("not json").ok, false);
  assert.equal(extractFarmConfig(null).ok, false);
  // All plots locked -> buy-first farm: no starter plots, but the
  // priced locked plot is still purchasable (the unpriced one is not
  // sold). No starter AND no purchasable plot is invalid.
  const locked = structuredClone(farmScene);
  locked.farming.plots[0].locked = true;
  const r1 = extractFarmConfig(locked);
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.deepEqual(r1.extracted.config.plotIds, []);
    assert.deepEqual(r1.extracted.config.plotGroups,
      [{ group: 0, price: 100, plotIds: ["land0-plot-2"] }]);
  }
  const unpriced = structuredClone(farmScene);
  unpriced.farming.plots[0].locked = true;
  delete (unpriced.farming.plots[1] as Record<string, unknown>).price;
  assert.equal(extractFarmConfig(unpriced).ok, false);
  // Crop price beyond the authority cap (scene validator only says >= 0).
  const pricey = structuredClone(farmScene);
  pricey.farming.crops[0].seedPrice = 2_000_000_000;
  assert.equal(extractFarmConfig(pricey).ok, false);
  // Duplicate plot ids.
  const dup = structuredClone(farmScene);
  dup.farming.plots.push({ ...dup.farming.plots[0] });
  assert.equal(extractFarmConfig(dup).ok, false);
});

test("farm config: numeric scene ids normalised to strings, no-land scenes keep all unlocked", () => {
  const r = extractFarmConfig({
    farming: {
      enabled: true, currencyName: "Coins", startingCoins: 0,
      plots: [{ id: 1, x: 0, y: 0, z: 0 }, { id: 2, x: 1, y: 0, z: 0 }],
      crops: [{ id: 7, name: "X", seedPrice: 1, sellPrice: 2,
        growthSec: 60, yield: 1, unlockLevel: 1 }],
    },
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.extracted.config.plotIds, ["1", "2"]);
  assert.equal(r.extracted.config.crops[0].id, "7");
});

test("farm fingerprint + public view hide processed keys", () => {
  const a = { type: "plant", plotId: "p1", cropId: "carrot",
    idempotencyKey: "k1", seedPrice: 0, balance: 999999 };
  // Client-supplied price/balance do not change the fingerprint.
  assert.equal(farmActionFingerprint(a),
    farmActionFingerprint({ type: "plant", plotId: "p1", cropId: "carrot" }));
  assert.notEqual(farmActionFingerprint(a),
    farmActionFingerprint({ type: "water", plotId: "p1" }));
  assert.equal(farmActionFingerprint({ type: "steal" }), null);
  assert.equal(farmActionFingerprint(null), null);

  const extracted = extractFarmConfig(farmScene);
  assert.equal(extracted.ok, true);
  if (!extracted.ok) return;
  const state = initialFarmState(extracted.extracted.config);
  state.processed["secret-key"] = "fingerprint";
  const view = publicFarmState(state, extracted.extracted.config, 1000);
  assert.equal("processed" in view, false);
  assert.deepEqual(view.plots["land0-plot-1"],
    { status: "empty", needsWater: false, remainingMs: 0 });
});

// ---------------------------------------------------------------------------
// Notifications validation
// ---------------------------------------------------------------------------

test("notifications: normalize accepts server events, rejects junk/self", () => {
  const ok = normalizeNotification({
    userId: "u2", actorId: "u1", type: "friend_request",
    title: " Mehedi sent you a friend request ",
    data: { fromUserId: "u1" },
  });
  assert.equal(ok?.title, "Mehedi sent you a friend request");
  assert.equal(ok?.body, "");
  assert.equal(ok?.dataJson, '{"fromUserId":"u1"}');
  assert.equal(normalizeNotification({
    userId: "u1", actorId: "u1", type: "system", title: "hi" }), null);
  assert.equal(normalizeNotification({
    userId: "u2", type: "push_everywhere", title: "hi" }), null);
  assert.equal(normalizeNotification({
    userId: "u2", type: "system", title: "  " }), null);
  assert.equal(normalizeNotification({
    userId: "u2", type: "system", title: "x".repeat(121) }), null);
  assert.equal(normalizeNotification({
    userId: "u2", type: "system", title: "hi",
    data: { blob: "x".repeat(2000) } }), null);
  assert.equal(normalizeNotification({
    userId: "u2", type: "system", title: "hi", data: [1] }), null);
  assert.equal(normalizeNotification(null), null);
});

test("notifications: pagination parse/clamp and row view", () => {
  assert.deepEqual(parsePagination(null, null),
    { ok: true, limit: 20, offset: 0 });
  assert.deepEqual(parsePagination("500", "999999"),
    { ok: true, limit: 100, offset: 10_000 });
  assert.deepEqual(parsePagination("0", "0"),
    { ok: true, limit: 1, offset: 0 });
  assert.equal(parsePagination("abc", null).ok, false);
  assert.equal(parsePagination(null, "-1").ok, false);
  const view = publicNotification({
    id: "n1", user_id: "u1", actor_id: null, type: "system",
    title: "t", body: "", data_json: "not json", is_read: 0,
    read_at: null, created_at: "2026-12-15",
  });
  assert.deepEqual([view.isRead, view.data], [false, {}]);
});

// ---------------------------------------------------------------------------
// Ed25519 dual-sign (generated test keypair only — no real secret)
// ---------------------------------------------------------------------------

test("ed25519: sign+verify roundtrip, invalid inputs fail soft to null", async () => {
  const pair = await crypto.subtle.generateKey(
    { name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey));
  const privB64 = btoa(String.fromCharCode(...pkcs8));
  const pubHex = [...rawPub]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const hash = await sha256HexBytes("package-bytes");

  const sig = await signEd25519PackageHash(privB64, hash);
  assert.match(sig ?? "", /^[0-9a-f]{128}$/);
  assert.equal(await verifyEd25519PackageSignature(pubHex, hash, sig), true);
  const otherHash = await sha256HexBytes("tampered");
  assert.equal(
    await verifyEd25519PackageSignature(pubHex, otherHash, sig), false);

  assert.equal(await signEd25519PackageHash(undefined, hash), null);
  assert.equal(await signEd25519PackageHash("", hash), null);
  assert.equal(await signEd25519PackageHash("not!base64", hash), null);
  assert.equal(await signEd25519PackageHash(
    btoa("not a pkcs8 key"), hash), null);
  assert.equal(await signEd25519PackageHash(privB64, "xyz"), null);
  assert.equal(normalizeEd25519PublicKeyHex(pubHex.toUpperCase()), pubHex);
  assert.equal(normalizeEd25519PublicKeyHex("abcd"), null);
  assert.equal(normalizeEd25519PublicKeyHex(undefined), null);

  // signedManifest: additive fields, private key never present.
  const manifest = await signedManifest({
    PACKAGE_ED25519_PRIVATE_KEY_PKCS8_B64: privB64,
    PACKAGE_ED25519_PUBLIC_KEY_HEX: pubHex,
  } as never, { contentHash: hash, name: "Game" });
  assert.equal(manifest.signature, null); // no HMAC secret configured
  assert.equal(manifest.signatureEd25519, sig);
  assert.equal(manifest.signaturePublicKeyHex, pubHex);
  assert.equal(JSON.stringify(manifest).includes(privB64), false);
  const unsigned = await signedManifest({} as never,
    { contentHash: hash, name: "Game" });
  assert.deepEqual(
    [unsigned.signature, unsigned.signatureEd25519,
     unsigned.signaturePublicKeyHex],
    [null, null, null]);
});

// ---------------------------------------------------------------------------
// Asset validation
// ---------------------------------------------------------------------------

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const WEBP = new Uint8Array([...new TextEncoder().encode("RIFF"),
  0x10, 0, 0, 0, ...new TextEncoder().encode("WEBP"), 1, 2]);
const GLB = new Uint8Array([...new TextEncoder().encode("glTF"), 2, 0, 0, 0]);
const WAV = new Uint8Array([...new TextEncoder().encode("RIFF"),
  0x10, 0, 0, 0, ...new TextEncoder().encode("WAVE"), 1, 2]);
const MP3 = new Uint8Array([...new TextEncoder().encode("ID3"), 3, 0, 0]);
const OGG = new Uint8Array([...new TextEncoder().encode("OggS"), 0, 2]);
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]);

test("assets: magic bytes accepted per type with canonical content type", () => {
  const cases: [string, Uint8Array, string, string][] = [
    ["hero.png", PNG, "texture", "image/png"],
    ["hero.jpg", JPG, "texture", "image/jpeg"],
    ["hero.webp", WEBP, "texture", "image/webp"],
    ["model.glb", GLB, "model", "model/gltf-binary"],
    ["sound.wav", WAV, "audio", "audio/wav"],
    ["sound.mp3", MP3, "audio", "audio/mpeg"],
    ["sound.ogg", OGG, "audio", "audio/ogg"],
    ["scene.gltf", new TextEncoder().encode('{"asset":{"version":"2.0"}}'),
      "model", "model/gltf+json"],
    ["mesh.obj", new TextEncoder().encode("# mesh\nv 0 0 0\nf 1 2 3\n"),
      "model", "model/obj"],
    ["textures/hero.png", PNG, "texture", "image/png"],
  ];
  for (const [name, bytes, kind, contentType] of cases) {
    const r = validateAssetUpload({ name, bytes });
    assert.equal(r.ok, true, name);
    if (r.ok) assert.deepEqual([r.kind, r.contentType], [kind, contentType]);
  }
});

test("assets: executable/mismatch/traversal/oversize rejected", () => {
  assert.equal(validateAssetUpload({ name: "evil.png", bytes: EXE }).ok, false);
  assert.equal(validateAssetUpload({ name: "evil.exe", bytes: EXE }).ok, false);
  assert.equal(validateAssetUpload({ name: "hero.png", bytes: JPG }).ok, false);
  assert.equal(validateAssetUpload(
    { name: "../hero.png", bytes: PNG }).ok, false);
  assert.equal(validateAssetUpload(
    { name: "a/../../hero.png", bytes: PNG }).ok, false);
  assert.equal(validateAssetUpload(
    { name: "%2e%2e/hero.png", bytes: PNG }).ok, false);
  assert.equal(validateAssetUpload({ name: "hero.png", bytes: PNG,
    contentType: "image/jpeg" }).ok, false);
  assert.equal(validateAssetUpload({ name: "hero.png", bytes: PNG,
    contentType: "application/octet-stream" }).ok, true);
  assert.equal(validateAssetUpload({ name: "hero.png",
    bytes: new Uint8Array(0) }).ok, false);
  assert.equal(validateAssetUpload({ name: "notes.txt",
    bytes: new TextEncoder().encode("hi") }).ok, false);
  assert.equal(validateAssetUpload({ name: "x.gltf",
    bytes: new TextEncoder().encode('{"nope":1}') }).ok, false);
  assert.equal(validateAssetUpload({ name: "x.obj",
    bytes: new TextEncoder().encode("just some prose here") }).ok, false);
  const big = validateAssetUpload(
    { name: "hero.png", bytes: PNG, maxBytes: 4 });
  assert.deepEqual([big.ok, !big.ok && big.status], [false, 413]);
  assert.equal(MAX_ASSET_BYTES, 2 * 1024 * 1024);
});

test("assets: base64 strict decode, size cap before decode, R2 key", () => {
  const b64 = btoa(String.fromCharCode(...PNG));
  const ok = decodeBase64Asset(b64);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.bytes, PNG);
  assert.equal(decodeBase64Asset("not base64!!").ok, false);
  assert.equal(decodeBase64Asset("").ok, false);
  assert.equal(decodeBase64Asset(42).ok, false);
  const over = decodeBase64Asset(b64, 4);
  assert.deepEqual([over.ok, !over.ok && over.status], [false, 413]);
  assert.equal(assetR2Key("game-1", "abc123", "hero.png"),
    "assets/game-1/abc123-hero.png");
  assert.equal(assetR2Key("../x", "abc", "a b.png"),
    "assets/..%2Fx/abc-a_b.png");
});

// ---------------------------------------------------------------------------
// Endpoints (fake D1 + fake R2)
// ---------------------------------------------------------------------------

async function fakeEnv(opts: { missingTables?: boolean } = {}) {
  const user = {
    id: "user-1", email: "mehedi@example.com", username: "Mehedi",
    password_hash: "x", character_type: "boy", developer_enabled: 1,
    is_admin: 0, suspended_at: null, created_at: "2026-12-15",
    avatar_url: null, display_name: null, bio: null,
    profile_display_name: null, profile_bio: null,
  };
  const token = "session-token-0123456789abcdef";
  const tokenHash = await hashToken(token);
  const sceneJson = JSON.stringify(farmScene);
  const game = { id: "game-1", developer_id: "user-1", title: "Farm",
    status: "published", current_version_id: "v1", max_players: 6 };
  const farmState = new Map<string, Record<string, any>>();
  const farmLedger: Record<string, any>[] = [];
  const notifications: Record<string, any>[] = [
    { id: "n1", user_id: "user-1", actor_id: "user-2",
      type: "friend_request", title: "A", body: "", data_json: "{}",
      is_read: 0, read_at: null, created_at: "2026-12-15 10:00:00" },
    { id: "n2", user_id: "user-1", actor_id: null, type: "system",
      title: "B", body: "", data_json: "{}", is_read: 0,
      read_at: null, created_at: "2026-12-15 09:00:00" },
    { id: "n3", user_id: "user-2", actor_id: null, type: "system",
      title: "C", body: "", data_json: "{}", is_read: 0,
      read_at: null, created_at: "2026-12-15 08:00:00" },
  ];
  const assets: Record<string, any>[] = [];
  const r2 = new Map<string, Uint8Array>();
  const missing = (table: string) => {
    if (opts.missingTables) throw new Error(`no such table: ${table}`);
  };

  const stmt = (sql: string) => ({
    args: [] as unknown[],
    bind(...a: unknown[]) { this.args = a; return this; },
    async first() {
      const a = this.args as any[];
      if (sql.includes("FROM sessions")) {
        return a[0] === tokenHash ? { ...user } : null;
      }
      if (sql.includes("JOIN game_versions")) {
        return a[0] === game.id ? { id: game.id, scene_json: sceneJson } : null;
      }
      if (sql.includes("FROM games WHERE id")) {
        return a[0] === game.id ? { ...game } : null;
      }
      if (sql.includes("FROM farm_state")) {
        missing("farm_state");
        return farmState.get(`${a[0]}:${a[1]}`) ?? null;
      }
      if (sql.includes("FROM farm_ledger")) {
        missing("farm_ledger");
        return farmLedger.find((r) => r.user_id === a[0]
          && r.game_id === a[1] && r.idempotency_key === a[2]) ?? null;
      }
      if (sql.includes("FROM notifications") && sql.includes("COUNT")) {
        missing("notifications");
        const own = notifications.filter((n) => n.user_id === a[0]);
        return sql.includes("AS total")
          ? { total: own.length,
              unread: own.filter((n) => !n.is_read).length }
          : { n: own.filter((n) => !n.is_read).length };
      }
      if (sql.includes("FROM game_assets WHERE id")) {
        missing("game_assets");
        return assets.find((r) => r.id === a[0]) ?? null;
      }
      if (sql.includes("FROM game_assets")) {
        missing("game_assets");
        return assets.find((r) => r.game_id === a[0]
          && r.sha256 === a[1] && r.name === a[2]) ?? null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async run() {
      const a = this.args as any[];
      let changes = 1;
      if (sql.includes("INSERT INTO farm_state")) {
        missing("farm_state");
        const key = `${a[0]}:${a[1]}`;
        if (farmState.has(key)) changes = 0;
        else farmState.set(key, { balance: a[2], level: a[3],
          state_json: a[4], version: 1 });
      } else if (sql.includes("UPDATE farm_state")) {
        missing("farm_state");
        const row = farmState.get(`${a[4]}:${a[5]}`);
        if (!row || row.version !== a[6]) changes = 0;
        else Object.assign(row, { balance: a[0], level: a[1],
          state_json: a[2], version: a[3] });
      } else if (sql.includes("INSERT INTO farm_ledger")) {
        missing("farm_ledger");
        const row = farmState.get(`${a[11]}:${a[12]}`);
        if (!row || row.version !== a[13] || row.state_json !== a[14]) {
          changes = 0;
        } else if (farmLedger.some((r) => r.user_id === a[1]
          && r.game_id === a[2] && r.idempotency_key === a[3])) {
          throw new Error("UNIQUE constraint failed");
        } else {
          farmLedger.push({ id: a[0], user_id: a[1], game_id: a[2],
            idempotency_key: a[3], action: a[4], fingerprint: a[10] });
        }
      } else if (sql.includes("INSERT INTO notifications")) {
        missing("notifications");
        notifications.unshift({ id: a[0], user_id: a[1], actor_id: a[2],
          type: a[3], title: a[4], body: a[5], data_json: a[6],
          is_read: 0, read_at: null, created_at: "2026-12-15 11:00:00" });
      } else if (sql.includes("UPDATE notifications")
        && sql.includes("WHERE user_id")) {
        missing("notifications");
        changes = 0;
        for (const n of notifications) {
          if (n.user_id === a[0] && !n.is_read) {
            n.is_read = 1; n.read_at = "now"; changes++;
          }
        }
      } else if (sql.includes("UPDATE notifications")) {
        missing("notifications");
        const n = notifications.find(
          (x) => x.id === a[0] && x.user_id === a[1]);
        if (!n) changes = 0;
        else { n.is_read = 1; n.read_at ??= "now"; }
      } else if (sql.includes("INSERT INTO game_assets")) {
        missing("game_assets");
        assets.unshift({ id: a[0], game_id: a[1], developer_id: a[2],
          name: a[3], kind: a[4], content_type: a[5], size_bytes: a[6],
          sha256: a[7], r2_key: a[8], created_at: "2026-12-15 11:00:00" });
      } else {
        throw new Error("unhandled run: " + sql);
      }
      return { success: true, meta: { changes } };
    },
    async all() {
      const a = this.args as any[];
      if (sql.includes("FROM notifications")) {
        missing("notifications");
        const own = notifications.filter((n) => n.user_id === a[0]);
        return { results: own.slice(a[2], a[2] + a[1]) };
      }
      if (sql.includes("FROM game_assets")) {
        missing("game_assets");
        const own = assets.filter((r) => r.game_id === a[0]);
        return { results: own.slice(a[2], a[2] + a[1]) };
      }
      throw new Error("unhandled all: " + sql);
    },
  });
  const env = {
    DB: {
      prepare: stmt,
      batch: async (stmts: { run: () => Promise<unknown> }[]) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    },
    PACKAGES: {
      put: async (key: string, bytes: Uint8Array) => { r2.set(key, bytes); },
    },
  } as never;
  const call = async (method: string, path: string, bodyObj?: unknown,
    withSession = true) => {
    const res = await worker.fetch(new Request(`https://api.example${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(withSession ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(bodyObj !== undefined ? { body: JSON.stringify(bodyObj) } : {}),
    }), env);
    return { status: res.status, data: await res.json() as Record<string, any> };
  };
  return { env, call, farmLedger, notifications, assets, r2 };
}

test("farm endpoints: init, plant, replay, conflict, water, not-ready", async () => {
  const { call, farmLedger } = await fakeEnv();
  assert.equal((await call("GET",
    "/api/player/games/game-1/farm/state", undefined, false)).status, 401);
  assert.equal((await call("GET",
    "/api/player/games/nope/farm/state")).status, 404);

  const init = await call("GET", "/api/player/games/game-1/farm/state");
  assert.equal(init.status, 200);
  assert.equal(init.data.state.balance, 500);
  assert.deepEqual([init.data.state.xp, init.data.state.level], [0, 1]);
  assert.deepEqual(init.data.config.plotIds, ["land0-plot-1"]);
  assert.equal(init.data.version, 1);
  assert.equal("processed" in init.data.state, false);

  const plant = { type: "plant", plotId: "land0-plot-1",
    cropId: "carrot", idempotencyKey: "plant-0001", seedPrice: 0 };
  const planted = await call("POST",
    "/api/player/games/game-1/farm/action", plant);
  assert.equal(planted.status, 200);
  assert.equal(planted.data.state.balance, 490); // scene price, not client's 0
  assert.deepEqual([planted.data.state.xp, planted.data.state.level], [2, 1]);
  assert.equal(planted.data.delta, -10);
  assert.equal(planted.data.version, 2);
  assert.equal(farmLedger.length, 1);

  const replay = await call("POST",
    "/api/player/games/game-1/farm/action", plant);
  assert.deepEqual([replay.status, replay.data.replayed,
    replay.data.state.balance], [200, true, 490]);
  assert.equal(farmLedger.length, 1); // no double-plant/double-charge

  const conflict = await call("POST", "/api/player/games/game-1/farm/action",
    { type: "water", plotId: "land0-plot-1", idempotencyKey: "plant-0001" });
  assert.deepEqual([conflict.status, conflict.data.code],
    [409, "idempotency_conflict"]);

  const locked = await call("POST", "/api/player/games/game-1/farm/action",
    { type: "plant", plotId: "land0-plot-2", cropId: "carrot",
      idempotencyKey: "plant-0002" });
  assert.deepEqual([locked.status, locked.data.code], [409, "plot_locked"]);

  const watered = await call("POST", "/api/player/games/game-1/farm/action",
    { action: { type: "water", plotId: "land0-plot-1",
      idempotencyKey: "water-0001" } });
  assert.equal(watered.status, 200);
  const early = await call("POST", "/api/player/games/game-1/farm/action",
    { type: "harvest", plotId: "land0-plot-1",
      idempotencyKey: "harvest-01" });
  assert.deepEqual([early.status, early.data.code], [409, "not_ready"]);
  assert.equal(typeof early.data.readyAtMs, "number");
  assert.equal(farmLedger.length, 2);
});

test("notification endpoints: own only, pagination, mark read/all", async () => {
  const { call, env, notifications } = await fakeEnv();
  const list = await call("GET", "/api/notifications?limit=1&offset=0");
  assert.equal(list.status, 200);
  assert.deepEqual([list.data.notifications.length, list.data.total,
    list.data.unreadCount], [1, 2, 2]);
  assert.equal(list.data.notifications[0].id, "n1");
  assert.equal((await call("GET", "/api/notifications?limit=abc")).status, 400);

  const count = await call("GET", "/api/notifications/unread-count");
  assert.equal(count.data.unreadCount, 2);
  // Another user's notification cannot be marked (or probed).
  assert.equal((await call("POST", "/api/notifications/n3/read", {})).status,
    404);
  const read = await call("POST", "/api/notifications/n1/read", {});
  assert.deepEqual([read.status, read.data.unreadCount], [200, 1]);
  const all = await call("POST", "/api/notifications/read-all", {});
  assert.deepEqual([all.data.markedRead, all.data.unreadCount], [1, 0]);

  // Server-side creation helper (friend/invite/gift wiring uses this).
  assert.equal(await createNotification(env as never, {
    userId: "user-1", actorId: "user-2", type: "gift_received",
    title: "user-2 sent you a gift", data: { giftId: "g1" },
  }), true);
  assert.equal(notifications[0].type, "gift_received");
  assert.equal(await createNotification(env as never, {
    userId: "user-1", actorId: "user-1", type: "system", title: "self",
  }), false);
});

test("asset endpoints: upload, dedupe, list, ownership, rejection", async () => {
  const { call, r2 } = await fakeEnv();
  const dataBase64 = btoa(String.fromCharCode(...PNG));
  const up = await call("POST", "/api/developer/games/game-1/assets",
    { name: "textures/hero.png", contentType: "image/png", dataBase64 });
  assert.equal(up.status, 201);
  assert.equal(up.data.asset.kind, "texture");
  assert.match(up.data.asset.r2Key,
    /^assets\/game-1\/[0-9a-f]{64}-hero\.png$/);
  assert.equal(r2.has(up.data.asset.r2Key), true);

  const again = await call("POST", "/api/developer/games/game-1/assets",
    { name: "textures/hero.png", dataBase64 });
  assert.deepEqual([again.status, again.data.deduplicated], [200, true]);

  const list = await call("GET", "/api/developer/games/game-1/assets");
  assert.equal(list.data.assets.length, 1);
  assert.equal(list.data.assets[0].name, "textures/hero.png");

  const evil = await call("POST", "/api/developer/games/game-1/assets", {
    name: "evil.png",
    dataBase64: btoa(String.fromCharCode(...EXE)),
  });
  assert.equal(evil.status, 400);
  assert.equal((await call("POST", "/api/developer/games/nope/assets",
    { name: "hero.png", dataBase64 })).status, 404);
  assert.equal((await call("GET", "/api/developer/games/game-1/assets",
    undefined, false)).status, 401);
});

test("pre-migration degradation: farm 503, inbox/assets empty, writes 503", async () => {
  const { call } = await fakeEnv({ missingTables: true });
  assert.equal((await call("GET",
    "/api/player/games/game-1/farm/state")).status, 503);
  const list = await call("GET", "/api/notifications");
  assert.deepEqual([list.status, list.data.notifications.length,
    list.data.unavailable], [200, 0, true]);
  const count = await call("GET", "/api/notifications/unread-count");
  assert.deepEqual([count.data.unreadCount, count.data.unavailable],
    [0, true]);
  assert.equal((await call("POST", "/api/notifications/read-all", {}))
    .status, 503);
  const assets = await call("GET", "/api/developer/games/game-1/assets");
  assert.deepEqual([assets.status, assets.data.assets.length,
    assets.data.unavailable], [200, 0, true]);
  assert.equal((await call("POST", "/api/developer/games/game-1/assets", {
    name: "hero.png",
    dataBase64: btoa(String.fromCharCode(...PNG)),
  })).status, 503);
});
