/**
 * GameVerse native game package format (`.gvpkg` formatVersion 2).
 *
 * This is the binary successor to the v1 JSON+base64 container in
 * `index.ts` (which stays untouched: backend, Studio/portal and the
 * shipping Capacitor app keep speaking v1 until the migration in
 * `docs/NATIVE_PACKAGE_MIGRATION.md` reaches their step). The same
 * `.gvpkg` extension is used; readers sniff the magic below, v1 readers
 * keep rejecting v2 by `formatVersion`, so nothing breaks silently.
 *
 * Layout (all integers little-endian, no timestamps anywhere, payloads
 * sorted by path — identical inputs produce byte-identical output):
 *
 *   Header (64 bytes)
 *     0   8s  magic "GVPKG\0\0\0"
 *     8   u16 formatVersion = 2
 *     10  u16 headerSize = 64
 *     12  u32 flags (bit0: signature section present, bit1: declarations)
 *     16  u32 sectionCount
 *     20  u32 reserved = 0
 *     24  u64 totalSize (whole file, trailer included)
 *     32  u64 sectionTableOffset (= 64)
 *     40  u64 trailerOffset
 *     48  16B reserved = 0
 *   Section table (sectionCount * 56 bytes)
 *     u32 type, u32 reserved, u64 offset, u64 length, 32B SHA-256(payload)
 *   Section payloads, each 8-byte aligned, zero padded between sections
 *     1 manifest      JSON, stable-sorted keys (NativePackageManifest)
 *     2 declarations  JSON: runtime/systems/interactions/rules/character
 *                     declarations extracted from manifest + scene, so the
 *                     native runtime can negotiate capabilities without
 *                     parsing the whole scene first
 *     3 index         JSON: [{path,kind,mime,offset,size,sha256}] where
 *                     offset is relative to the assets section start
 *     4 assets        raw file bytes concatenated (scene JSON verbatim,
 *                     textures/models/audio with no base64 overhead)
 *     5 signature     optional, reserved: detached signature over the
 *                     whole-file SHA-256. Absent in v2.0; the backend's
 *                     existing contentHash + HMAC/Ed25519 signing remains
 *                     the authenticity gate until this section is used.
 *   Trailer (40 bytes)
 *     32B SHA-256 of every preceding byte, then 8s "GVPKGEND"
 *
 * Integrity model: per-asset SHA-256 + per-section SHA-256 + trailer
 * SHA-256 detect corruption/tampering of any byte. Authenticity still
 * comes from the server-published contentHash/signature the client
 * checks before install (see docs/hybrid-runtime.md) — a self-hash
 * alone never proves who produced a package.
 */
import { PLATFORM } from "../../shared-types/src/index.ts";
import {
  sha256Hex, packagePathProblem, isValidVersion, DEFAULT_PACKAGE_LIMITS,
} from "./index.ts";
import type { PackageLimits, ValidationIssue, ValidationReport } from "./index.ts";

export const NATIVE_PACKAGE_FORMAT_VERSION = 2;
export const NATIVE_PACKAGE_MAGIC = new Uint8Array([0x47, 0x56, 0x50, 0x4b, 0x47, 0, 0, 0]); // "GVPKG\0\0\0"
const TRAILER_MAGIC = new TextEncoder().encode("GVPKGEND");
const HEADER_SIZE = 64;
const SECTION_ENTRY_SIZE = 56;
const TRAILER_SIZE = 40;
const MAX_SECTIONS = 16;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_CONTAINER_BYTES = 128 * 1024 * 1024;

export const NativeSection = {
  Manifest: 1, Declarations: 2, Index: 3, Assets: 4, Signature: 5,
} as const;

export interface NativePackageManifest {
  format: "gameverse-package";
  formatVersion: 2;
  gameId: string;
  title: string;
  version: string;
  category: string;
  entryScene: string;
  /** Developer-chosen lobby size, 1..PLATFORM.maxPlayersPerRoom. */
  maxPlayers: number;
  sceneFormat: string;
  sceneVersion: number | null;
  engine: {
    compatibility: string;
    minNativeRuntime: string;
    renderers: string[];
  };
  permissions: string[];
  /** Asset paths, mirroring the v1 manifest `assets` list. */
  assets: string[];
  source: {
    kind: "scene-json";
    /** SHA-256 of the legacy manifest.json this was converted from. */
    legacyManifestSha256: string | null;
  };
  /** The original legacy manifest, verbatim, for lossless migration. */
  legacy: Record<string, unknown>;
}

export interface NativeAssetMeta {
  path: string;
  kind: "scene" | "texture" | "model" | "audio" | "script" | "data";
  mime: string;
  offset: number; // relative to assets section
  size: number;
  sha256: string;
}

export interface BuiltNativePackage {
  bytes: Uint8Array;
  /** SHA-256 of `bytes` — the value published as backend contentHash. */
  sha256: string;
  manifest: NativePackageManifest;
  declarations: Record<string, unknown>;
  assets: NativeAssetMeta[];
  report: ValidationReport;
}

export interface ParsedNativePackage {
  ok: boolean;
  report: ValidationReport;
  manifest: NativePackageManifest | null;
  declarations: Record<string, unknown> | null;
  assets: NativeAssetMeta[];
  files: Map<string, Uint8Array>;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const KIND_BY_EXT: Record<string, { kind: NativeAssetMeta["kind"]; mime: string }> = {
  json: { kind: "scene", mime: "application/json" },
  png: { kind: "texture", mime: "image/png" },
  jpg: { kind: "texture", mime: "image/jpeg" },
  jpeg: { kind: "texture", mime: "image/jpeg" },
  webp: { kind: "texture", mime: "image/webp" },
  glb: { kind: "model", mime: "model/gltf-binary" },
  gltf: { kind: "model", mime: "model/gltf+json" },
  mp3: { kind: "audio", mime: "audio/mpeg" },
  ogg: { kind: "audio", mime: "audio/ogg" },
  wav: { kind: "audio", mime: "audio/wav" },
  js: { kind: "script", mime: "text/javascript" },
  txt: { kind: "data", mime: "text/plain" },
  md: { kind: "data", mime: "text/markdown" },
};

export function assetKind(path: string): { kind: NativeAssetMeta["kind"]; mime: string } {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  return KIND_BY_EXT[ext] ?? { kind: "data", mime: "application/octet-stream" };
}

/** True when the bytes carry the v2 magic (v1 containers are JSON text). */
export function isNativePackage(input: Uint8Array): boolean {
  return input.length >= 8 && NATIVE_PACKAGE_MAGIC.every((b, i) => input[i] === b);
}

function validateNativeContents(
  manifest: NativePackageManifest,
  files: Map<string, Uint8Array>,
  limits: PackageLimits,
): ValidationReport {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (code: string, message: string, path?: string) =>
    errors.push(path ? { code, message, path } : { code, message });
  if (!manifest.gameId) err("manifest", "gameId is required");
  if (!isValidVersion(manifest.version)) err("version", `version "${manifest.version}" is not x.y.z`);
  if (!Number.isInteger(manifest.maxPlayers) || manifest.maxPlayers < 1 ||
      manifest.maxPlayers > PLATFORM.maxPlayersPerRoom) {
    err("max-players", `maxPlayers must be 1-${PLATFORM.maxPlayersPerRoom} (developer-chosen)`);
  }
  if (files.size === 0) err("empty", "Package contains no files");
  if (files.size > limits.maxFiles) err("too-many-files", `${files.size} files > limit ${limits.maxFiles}`);
  let total = 0;
  const seenLower = new Map<string, string>();
  for (const [path, bytes] of files) {
    const problem = packagePathProblem(path); // includes protected character/engine paths
    if (problem) err("unsafe-path", `${path}: ${problem}`, path);
    const lower = path.toLowerCase();
    const prev = seenLower.get(lower);
    if (prev !== undefined && prev !== path) err("duplicate-path", `"${prev}" and "${path}" collide`, path);
    seenLower.set(lower, path);
    total += bytes.length;
    if (bytes.length > limits.maxSingleFileBytes) err("file-too-large", `${path} exceeds single-file limit`, path);
    if (bytes.length === 0) warnings.push({ code: "empty-file", message: `${path} is empty`, path });
  }
  if (total > limits.maxTotalBytes) err("package-too-large", `files total ${total} > limit ${limits.maxTotalBytes}`);
  if (!files.has(manifest.entryScene)) {
    err("missing-entry-scene", `Entry scene "${manifest.entryScene}" is not in the package`, manifest.entryScene);
  }
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Build a deterministic v2 container. Throws on invalid contents — an
 * invalid package is never serialized (same contract as v1 buildPackage).
 */
export async function buildNativePackage(input: {
  manifest: NativePackageManifest;
  declarations: Record<string, unknown>;
  files: Map<string, Uint8Array>;
  limits?: Partial<PackageLimits>;
}): Promise<BuiltNativePackage> {
  const limits = { ...DEFAULT_PACKAGE_LIMITS, ...(input.limits ?? {}) };
  const report = validateNativeContents(input.manifest, input.files, limits);
  if (!report.ok) {
    throw new Error("Native package validation failed: " +
      report.errors.map((e) => e.message).join("; "));
  }
  const paths = [...input.files.keys()].sort();
  const assets: NativeAssetMeta[] = [];
  let assetBytesTotal = 0;
  for (const path of paths) {
    const bytes = input.files.get(path)!;
    const { kind, mime } = assetKind(path);
    assets.push({
      path, kind: path === input.manifest.entryScene ? "scene" : kind, mime,
      offset: assetBytesTotal, size: bytes.length, sha256: await sha256Hex(bytes),
    });
    assetBytesTotal += bytes.length;
  }
  const enc = new TextEncoder();
  const manifestBytes = enc.encode(stableStringify(input.manifest));
  const declarationsBytes = enc.encode(stableStringify(input.declarations));
  const indexBytes = enc.encode(stableStringify({ assets }));
  const assetsBlob = new Uint8Array(assetBytesTotal);
  for (const a of assets) assetsBlob.set(input.files.get(a.path)!, a.offset);

  const sections: { type: number; payload: Uint8Array }[] = [
    { type: NativeSection.Manifest, payload: manifestBytes },
    { type: NativeSection.Declarations, payload: declarationsBytes },
    { type: NativeSection.Index, payload: indexBytes },
    { type: NativeSection.Assets, payload: assetsBlob },
  ];
  const align8 = (n: number) => Math.ceil(n / 8) * 8;
  let cursor = HEADER_SIZE + sections.length * SECTION_ENTRY_SIZE;
  const placed = sections.map((s) => {
    cursor = align8(cursor);
    const at = { ...s, offset: cursor };
    cursor += s.payload.length;
    return at;
  });
  const trailerOffset = align8(cursor);
  const totalSize = trailerOffset + TRAILER_SIZE;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out.set(NATIVE_PACKAGE_MAGIC, 0);
  view.setUint16(8, NATIVE_PACKAGE_FORMAT_VERSION, true);
  view.setUint16(10, HEADER_SIZE, true);
  view.setUint32(12, 0b10, true); // declarations present, no signature section
  view.setUint32(16, sections.length, true);
  view.setBigUint64(24, BigInt(totalSize), true);
  view.setBigUint64(32, BigInt(HEADER_SIZE), true);
  view.setBigUint64(40, BigInt(trailerOffset), true);
  for (let i = 0; i < placed.length; i++) {
    const s = placed[i];
    const at = HEADER_SIZE + i * SECTION_ENTRY_SIZE;
    view.setUint32(at, s.type, true);
    view.setBigUint64(at + 8, BigInt(s.offset), true);
    view.setBigUint64(at + 16, BigInt(s.payload.length), true);
    out.set(hexToBytes(await sha256Hex(s.payload)), at + 24);
    out.set(s.payload, s.offset);
  }
  out.set(hexToBytes(await sha256Hex(out.subarray(0, trailerOffset))), trailerOffset);
  out.set(TRAILER_MAGIC, trailerOffset + 32);
  return {
    bytes: out, sha256: await sha256Hex(out), manifest: input.manifest,
    declarations: input.declarations, assets, report,
  };
}

/**
 * Parse and fully verify a v2 container. Never throws on bad input:
 * every problem lands in the report (same contract as v1 parsePackage).
 * All offsets/lengths are bounds- and overflow-checked before any read,
 * so a hostile container cannot drive out-of-range access or huge
 * allocations in the native reader that mirrors this logic.
 */
export async function parseNativePackage(
  input: Uint8Array,
  opts?: { limits?: Partial<PackageLimits> },
): Promise<ParsedNativePackage> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const files = new Map<string, Uint8Array>();
  const fail = (manifest: NativePackageManifest | null = null,
    declarations: Record<string, unknown> | null = null,
    assets: NativeAssetMeta[] = []): ParsedNativePackage => ({
    ok: false, report: { ok: false, errors, warnings }, manifest, declarations, assets, files,
  });
  const err = (code: string, message: string, path?: string) =>
    errors.push(path ? { code, message, path } : { code, message });

  if (!isNativePackage(input)) { err("magic", "Not a native .gvpkg (bad magic)"); return fail(); }
  if (input.length < HEADER_SIZE + TRAILER_SIZE) { err("truncated", "Container too small"); return fail(); }
  if (input.length > MAX_CONTAINER_BYTES) { err("package-too-large", "Container exceeds size limit"); return fail(); }
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const u64 = (at: number): number => {
    const v = view.getBigUint64(at, true);
    return v > BigInt(Number.MAX_SAFE_INTEGER) ? Number.POSITIVE_INFINITY : Number(v);
  };
  if (view.getUint16(8, true) !== NATIVE_PACKAGE_FORMAT_VERSION) {
    err("format-version", `Unsupported native formatVersion ${view.getUint16(8, true)}`); return fail();
  }
  if (view.getUint16(10, true) !== HEADER_SIZE) { err("header", "Bad header size"); return fail(); }
  const sectionCount = view.getUint32(16, true);
  const totalSize = u64(24);
  const tableOffset = u64(32);
  const trailerOffset = u64(40);
  if (sectionCount < 1 || sectionCount > MAX_SECTIONS) { err("sections", "Bad section count"); return fail(); }
  if (totalSize !== input.length) err("size-mismatch", `Header totalSize ${totalSize} != actual ${input.length}`);
  if (tableOffset !== HEADER_SIZE || tableOffset + sectionCount * SECTION_ENTRY_SIZE > input.length) {
    err("sections", "Section table out of bounds"); return fail();
  }
  if (trailerOffset + TRAILER_SIZE !== input.length || trailerOffset < tableOffset) {
    err("trailer", "Trailer out of bounds"); return fail();
  }
  if (!TRAILER_MAGIC.every((b, i) => input[trailerOffset + 32 + i] === b)) {
    err("trailer", "Bad trailer magic");
  }
  const trailerHash = bytesToHex(input.subarray(trailerOffset, trailerOffset + 32));
  if (trailerHash !== await sha256Hex(input.subarray(0, trailerOffset))) {
    err("hash-mismatch", "Trailer SHA-256 mismatch (tampered or corrupted)");
  }

  const sections = new Map<number, Uint8Array>();
  for (let i = 0; i < sectionCount; i++) {
    const at = tableOffset + i * SECTION_ENTRY_SIZE;
    const type = view.getUint32(at, true);
    const offset = u64(at + 8);
    const length = u64(at + 16);
    if (sections.has(type)) { err("sections", `Duplicate section type ${type}`); continue; }
    if (!Number.isFinite(offset) || !Number.isFinite(length) ||
        offset < tableOffset + sectionCount * SECTION_ENTRY_SIZE ||
        offset + length > trailerOffset) {
      err("sections", `Section ${type} out of bounds`); continue;
    }
    const payload = input.subarray(offset, offset + length);
    if (bytesToHex(input.subarray(at + 24, at + 56)) !== await sha256Hex(payload)) {
      err("hash-mismatch", `Section ${type} SHA-256 mismatch`); continue;
    }
    sections.set(type, payload);
  }
  for (const required of [NativeSection.Manifest, NativeSection.Index, NativeSection.Assets]) {
    if (!sections.has(required)) err("sections", `Missing required section ${required}`);
  }
  if (errors.length > 0 && !sections.has(NativeSection.Manifest)) return fail();

  const parseJsonSection = (type: number): unknown => {
    const raw = sections.get(type);
    if (!raw) return null;
    if (raw.length > MAX_MANIFEST_BYTES && type !== NativeSection.Index) {
      err("sections", `Section ${type} too large`); return null;
    }
    try { return JSON.parse(new TextDecoder().decode(raw)); }
    catch { err("unparseable", `Section ${type} is not valid JSON`); return null; }
  };
  const manifest = parseJsonSection(NativeSection.Manifest) as NativePackageManifest | null;
  const declarations = parseJsonSection(NativeSection.Declarations) as Record<string, unknown> | null;
  const index = parseJsonSection(NativeSection.Index) as { assets?: NativeAssetMeta[] } | null;
  if (!manifest || manifest.formatVersion !== 2) {
    err("manifest", "Manifest missing or not formatVersion 2"); return fail(manifest, declarations);
  }
  const assetsBlob = sections.get(NativeSection.Assets) ?? new Uint8Array();
  const assets = Array.isArray(index?.assets) ? index.assets : [];
  if (assets.length === 0) err("index", "Asset index is empty");
  const seen = new Set<string>();
  for (const a of assets) {
    if (typeof a?.path !== "string" || seen.has(a.path)) {
      err("duplicate-path", `Duplicate/invalid asset entry ${String(a?.path)}`); continue;
    }
    seen.add(a.path);
    const problem = packagePathProblem(a.path);
    if (problem) { err("unsafe-path", `${a.path}: ${problem}`, a.path); continue; }
    if (!Number.isSafeInteger(a.offset) || !Number.isSafeInteger(a.size) ||
        a.offset < 0 || a.size < 0 || a.offset + a.size > assetsBlob.length) {
      err("index", `${a.path} range out of bounds`, a.path); continue;
    }
    const bytes = assetsBlob.subarray(a.offset, a.offset + a.size);
    if (await sha256Hex(bytes) !== a.sha256) {
      err("hash-mismatch", `${a.path} failed SHA-256 verification`, a.path); continue;
    }
    files.set(a.path, new Uint8Array(bytes));
  }
  const limits = { ...DEFAULT_PACKAGE_LIMITS, ...(opts?.limits ?? {}) };
  const content = validateNativeContents(manifest, files, limits);
  for (const e of content.errors) if (e.code !== "unsafe-path") errors.push(e);
  warnings.push(...content.warnings);
  return {
    ok: errors.length === 0,
    report: { ok: errors.length === 0, errors, warnings },
    manifest, declarations, assets, files,
  };
}

// ---------------------------------------------------------------------------
// Converter: legacy scene.json package -> native v2
// ---------------------------------------------------------------------------

export interface ConvertScenePackageInput {
  /** Directory/game slug; used when the legacy manifest has no `id`. */
  gameIdHint: string;
  /** Parsed legacy manifest.json. */
  legacyManifest: Record<string, unknown>;
  /** Raw legacy manifest.json bytes (hashed into the v2 manifest). */
  legacyManifestBytes?: Uint8Array;
  /** Raw scene.json bytes — embedded verbatim, never re-serialized. */
  sceneBytes: Uint8Array;
  /** Extra package files (thumbnail, textures, models, audio...). */
  extraFiles?: Map<string, Uint8Array>;
}

export interface ConvertedScenePackage extends BuiltNativePackage {
  conversionWarnings: string[];
}

const asRecord = (v: unknown): Record<string, unknown> =>
  (typeof v === "object" && v !== null && !Array.isArray(v)) ? v as Record<string, unknown> : {};
const asString = (v: unknown, fallback = ""): string => typeof v === "string" && v ? v : fallback;

/**
 * Convert one existing scene.json package (FarmVerse / Parkour Adventure /
 * Egg Heist shape: manifest.json + scene.json [+ thumbnail]) to native v2.
 * Lossless: the scene bytes and the whole legacy manifest ride along
 * verbatim; declarations are *extracted views*, never replacements.
 * Developer logic sources (e.g. farmverse.cpp) are declared, not embedded:
 * native code never ships inside a downloadable package.
 */
export async function convertScenePackage(
  input: ConvertScenePackageInput,
): Promise<ConvertedScenePackage> {
  const warnings: string[] = [];
  const legacy = input.legacyManifest;
  let scene: Record<string, unknown>;
  try {
    scene = asRecord(JSON.parse(new TextDecoder().decode(input.sceneBytes)));
  } catch {
    throw new Error("scene.json is not valid JSON — refusing to convert");
  }
  if (Object.keys(scene).length === 0) throw new Error("scene.json is not a JSON object");

  const gameId = asString(legacy.id, input.gameIdHint);
  if (!legacy.id) warnings.push(`legacy manifest has no id; using hint "${input.gameIdHint}"`);
  const entryScene = asString(legacy.entryScene, "scene.json");
  const runtime = asRecord(scene.runtime);
  const runtimeMultiplayer = asRecord(runtime.multiplayer);
  const maxPlayers = typeof legacy.maxPlayers === "number" ? legacy.maxPlayers
    : typeof runtimeMultiplayer.maxPlayers === "number" ? runtimeMultiplayer.maxPlayers : 1;
  if (typeof legacy.maxPlayers !== "number" && typeof runtimeMultiplayer.maxPlayers !== "number") {
    warnings.push("no maxPlayers declared; defaulting to 1 (developer must declare lobby size)");
  }
  const logic = asRecord(legacy.logic);
  if (logic.source) {
    warnings.push(`logic source "${String(logic.source)}" declared only, not embedded in package`);
  }

  const files = new Map<string, Uint8Array>();
  files.set(entryScene, input.sceneBytes);
  for (const [path, bytes] of input.extraFiles ?? []) {
    if (path === entryScene) { warnings.push(`extra file "${path}" skipped (entry scene)`); continue; }
    files.set(path, bytes);
  }

  const characterSystem = asRecord(legacy.characterSystem);
  const declarations: Record<string, unknown> = {
    // Protected platform character system: declaration only, packages can
    // never carry character/movement/animation replacements (path rules).
    characterSystem: Object.keys(characterSystem).length ? characterSystem : {
      characters: ["boy", "girl"], movement: "platform-controlled",
      animation: "platform-controlled", protected: true,
    },
    rules: asRecord(legacy.rules),
    systems: Object.keys(asRecord(legacy.systems)).length ? legacy.systems : (scene.systems ?? {}),
    interactions: scene.interactions ?? null,
    runtime: Object.keys(runtime).length ? runtime : null,
    capabilities: Array.isArray(asRecord(legacy.runtime).capabilities)
      ? asRecord(legacy.runtime).capabilities
      : (Array.isArray(runtime.capabilities) ? runtime.capabilities : []),
    logic: Object.keys(logic).length ? logic : null,
    scene: {
      format: scene.format ?? null, version: scene.version ?? null,
      platforms: Array.isArray(scene.platforms) ? scene.platforms.length : 0,
      objects: Array.isArray(scene.objects) ? scene.objects.length : 0,
      checkpoints: Array.isArray(scene.checkpoints) ? scene.checkpoints.length : 0,
    },
  };

  const manifest: NativePackageManifest = {
    format: "gameverse-package",
    formatVersion: 2,
    gameId,
    title: asString(legacy.title, asString(scene.name, gameId)),
    version: asString(legacy.version, "1.0.0"),
    category: asString(legacy.category, "adventure"),
    entryScene,
    maxPlayers,
    sceneFormat: asString(legacy.sceneFormat, "3d"),
    sceneVersion: typeof legacy.sceneVersion === "number" ? legacy.sceneVersion
      : typeof scene.version === "number" ? scene.version : null,
    engine: {
      compatibility: asString(legacy.engineCompatibility, ">=0.1.0"),
      minNativeRuntime: "0.1.0",
      renderers: ["vulkan", "gles3"],
    },
    permissions: Array.isArray(legacy.permissions)
      ? legacy.permissions.filter((p): p is string => typeof p === "string") : [],
    assets: [...files.keys()].sort(),
    source: {
      kind: "scene-json",
      legacyManifestSha256: input.legacyManifestBytes
        ? await sha256Hex(input.legacyManifestBytes) : null,
    },
    legacy,
  };

  const built = await buildNativePackage({ manifest, declarations, files });
  return { ...built, conversionWarnings: warnings };
}
