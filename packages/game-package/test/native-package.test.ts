import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  convertScenePackage, parseNativePackage, buildNativePackage,
  isNativePackage, NATIVE_PACKAGE_MAGIC,
} from "../src/native.ts";
import type { ConvertedScenePackage } from "../src/native.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const GAMES = [
  { dir: "games/farmverse", gameId: "farmverse", version: "2.9.3", maxPlayers: 6 },
  { dir: "games/parkour-adventure", gameId: "parkour-adventure", version: "1.2.1", maxPlayers: 20 },
  { dir: "games/egg-heist", gameId: "egg-heist", version: "1.0.0", maxPlayers: 20 },
];

async function convert(dir: string): Promise<ConvertedScenePackage> {
  const manifestBytes = readFileSync(join(ROOT, dir, "manifest.json"));
  const legacyManifest = JSON.parse(manifestBytes.toString("utf8"));
  const extraFiles = new Map<string, Uint8Array>();
  for (const name of ["thumbnail.webp", "thumbnail.png"]) {
    const p = join(ROOT, dir, name);
    if (existsSync(p)) { extraFiles.set(name, readFileSync(p)); break; }
  }
  return convertScenePackage({
    gameIdHint: dir.split("/").pop()!,
    legacyManifest,
    legacyManifestBytes: new Uint8Array(manifestBytes),
    sceneBytes: new Uint8Array(readFileSync(join(ROOT, dir, "scene.json"))),
    extraFiles,
  });
}

for (const game of GAMES) {
  test(`converts ${game.dir} losslessly and round-trips`, async () => {
    const built = await convert(game.dir);
    assert.equal(built.manifest.gameId, game.gameId);
    assert.equal(built.manifest.version, game.version);
    assert.equal(built.manifest.maxPlayers, game.maxPlayers);
    assert.equal(built.manifest.formatVersion, 2);
    assert.ok(isNativePackage(built.bytes));
    assert.deepEqual([...built.bytes.subarray(0, 8)], [...NATIVE_PACKAGE_MAGIC]);
    assert.match(built.sha256, /^[0-9a-f]{64}$/);

    const parsed = await parseNativePackage(built.bytes);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.report));
    // Scene bytes are embedded verbatim — never re-serialized.
    const sceneOnDisk = readFileSync(join(ROOT, game.dir, "scene.json"));
    assert.deepEqual(Buffer.from(parsed.files.get("scene.json")!), sceneOnDisk);
    assert.equal(parsed.manifest?.legacy.title, built.manifest.legacy.title);
    const decl = parsed.declarations as Record<string, any>;
    assert.equal(decl.characterSystem.protected, true);
    assert.equal(decl.characterSystem.movement, "platform-controlled");
    assert.ok(Array.isArray(decl.capabilities) && decl.capabilities.length > 0);
    assert.ok(decl.scene.objects > 0);
  });
}

test("conversion is deterministic (byte-identical, same contentHash)", async () => {
  const a = await convert("games/egg-heist");
  const b = await convert("games/egg-heist");
  assert.deepEqual(a.bytes, b.bytes);
  assert.equal(a.sha256, b.sha256);
});

test("binary container beats v1 base64 size for a thumbnail package", async () => {
  const built = await convert("games/farmverse");
  const rawTotal = built.assets.reduce((n, a) => n + a.size, 0);
  // v1 would pay ~33% base64 overhead on every file; v2 overhead is the
  // header/table/manifest/declarations/index/trailer only.
  assert.ok(built.bytes.length < rawTotal * 1.1,
    `v2 ${built.bytes.length} vs raw ${rawTotal}`);
});

test("farm declarations carry systems/interactions/logic, cpp not embedded", async () => {
  const built = await convert("games/farmverse");
  const decl = built.declarations as Record<string, any>;
  assert.ok(decl.systems.growGrid);
  assert.ok(decl.interactions);
  assert.equal(decl.logic.source, "farmverse.cpp");
  assert.ok(!built.assets.some((a) => a.path.endsWith(".cpp")));
  assert.ok(built.conversionWarnings.some((w) => w.includes("farmverse.cpp")));
});

test("parkour manifest without id falls back to the directory hint", async () => {
  const built = await convert("games/parkour-adventure");
  assert.equal(built.manifest.gameId, "parkour-adventure");
  assert.ok(built.conversionWarnings.some((w) => w.includes("no id")));
});

test("tampered asset byte, manifest byte and truncation are all rejected", async () => {
  const built = await convert("games/egg-heist");
  const flip = (at: number) => {
    const copy = new Uint8Array(built.bytes);
    copy[at] ^= 0xff;
    return copy;
  };
  // Last asset byte sits just before alignment padding + trailer.
  for (const [label, bytes] of [
    ["asset/trailer region", flip(built.bytes.length - 41)],
    ["header totalSize", flip(24)],
    ["section table hash", flip(64 + 24)],
  ] as const) {
    const parsed = await parseNativePackage(bytes);
    assert.equal(parsed.ok, false, label);
    assert.ok(parsed.report.errors.length > 0, label);
  }
  const truncated = await parseNativePackage(built.bytes.subarray(0, built.bytes.length - 100));
  assert.equal(truncated.ok, false);
  const notNative = await parseNativePackage(new TextEncoder().encode('{"format":"gameverse-package"}'));
  assert.equal(notNative.ok, false);
  assert.equal(notNative.report.errors[0].code, "magic");
});

test("protected character/engine assets and bad lobby size are rejected", async () => {
  const built = await convert("games/egg-heist");
  await assert.rejects(buildNativePackage({
    manifest: built.manifest,
    declarations: built.declarations,
    files: new Map([
      ["scene.json", built.bytes.subarray(0, 10)],
      ["character/boy.glb", new Uint8Array([1, 2, 3])],
    ]),
  }), /protected platform system/);
  await assert.rejects(buildNativePackage({
    manifest: { ...built.manifest, maxPlayers: 51 },
    declarations: built.declarations,
    files: new Map([["scene.json", new Uint8Array([123, 125])]]),
  }), /maxPlayers must be 1-50/);
});

test("invalid scene JSON refuses conversion", async () => {
  await assert.rejects(convertScenePackage({
    gameIdHint: "x",
    legacyManifest: { id: "x", version: "1.0.0" },
    sceneBytes: new TextEncoder().encode("not json"),
  }), /not valid JSON/);
});
