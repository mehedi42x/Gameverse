/**
 * GameVerse game package format (`.gvpkg`), format version 1.
 *
 * A package is a deterministic JSON container:
 *   { format, formatVersion, manifest, files: [{path,size,sha256,contentBase64}] }
 * Files are sorted by path and the manifest is serialized with sorted keys,
 * so building the same inputs always produces byte-identical output (and
 * therefore the same package SHA-256). There are no timestamps inside.
 *
 * JSON+base64 costs ~33% size overhead versus a binary archive; that is an
 * accepted Phase 4 trade-off for a format that is trivially inspectable and
 * validatable identically in Workers, Node and the Android WebView runtime.
 * A binary container can be introduced as formatVersion 2 without breaking
 * the manifest or validation rules.
 *
 * Validation is the security gate for publishing: unsafe paths, protected
 * platform paths (default Boy/Girl character system, engine internals),
 * oversize content, disallowed file types, missing entry scene/assets,
 * scripts that fail the SDK static filter, and engine incompatibility are
 * all rejected here, before a version can reach review.
 */
import {
  validateManifest, PROTECTED_PACKAGE_PATHS, PLATFORM,
} from "../../shared-types/src/index.ts";
import type { GameManifest } from "../../shared-types/src/index.ts";
import { validateScript, ALL_SDK_PERMISSIONS } from "../../game-sdk/src/index.ts";

export type { GameManifest };

/** Current GameVerse engine version packages are checked against. */
export const ENGINE_VERSION = "0.1.0";
export const PACKAGE_FORMAT = "gameverse-package";
export const PACKAGE_FORMAT_VERSION = 1;

export interface PackageLimits {
  maxFiles: number;
  maxTotalBytes: number;
  maxSingleFileBytes: number;
}

export const DEFAULT_PACKAGE_LIMITS: PackageLimits = {
  maxFiles: 500,
  maxTotalBytes: 100 * 1024 * 1024,
  maxSingleFileBytes: 25 * 1024 * 1024,
};

/** Extensions a developer package may contain. Anything else is rejected. */
export const ALLOWED_PACKAGE_EXTENSIONS: readonly string[] = [
  "json", // scenes, UI definitions, gameverse.json
  "js", // developer scripts (SDK-sandboxed, statically validated)
  "png", "jpg", "jpeg", "webp", // textures / thumbnail
  "glb", "gltf", // models (never the protected characters)
  "mp3", "ogg", "wav", // audio
  "txt", "md", // plain-text data / credits
];

export interface ValidationIssue { code: string; message: string; path?: string }
export interface ValidationReport {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export class PackageValidationError extends Error {
  readonly report: ValidationReport;
  constructor(report: ValidationReport) {
    super(
      "Package validation failed: " +
      report.errors.map((e) => e.message).join("; "),
    );
    this.name = "PackageValidationError";
    this.report = report;
  }
}

export interface PackageFileMeta {
  path: string;
  size: number;
  sha256: string;
}

export interface BuiltPackage {
  /** Serialized .gvpkg container bytes, ready to store in R2. */
  bytes: Uint8Array;
  /** SHA-256 of `bytes`. */
  sha256: string;
  manifest: GameManifest;
  files: PackageFileMeta[];
  totalFileBytes: number;
  report: ValidationReport;
}

export interface ParsedPackage {
  ok: boolean;
  report: ValidationReport;
  manifest: GameManifest | null;
  /** Decoded file contents by path (only entries that decoded cleanly). */
  files: Map<string, Uint8Array>;
  fileMeta: PackageFileMeta[];
  totalFileBytes: number;
}

// ---------------------------------------------------------------------------
// Hashing / encoding helpers (WebCrypto + base64, Workers- and Node-safe)
// ---------------------------------------------------------------------------

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

// ---------------------------------------------------------------------------
// Path rules
// ---------------------------------------------------------------------------

/** Returns a problem description, or null when the path is safe to package. */
export function packagePathProblem(path: unknown): string | null {
  if (typeof path !== "string" || path.length === 0) return "path is empty";
  if (path.length > 256) return "path is over 256 characters";
  if (path.includes("\0")) return "path contains a null byte";
  if (path.includes("\\")) return "path must use forward slashes";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "path must be relative";
  const segments = path.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    return "path contains an empty, '.' or '..' segment";
  }
  const lower = path.toLowerCase();
  if (PROTECTED_PACKAGE_PATHS.some((p) => lower.includes(p))) {
    return "path targets a protected platform system (character/engine) and may not be replaced";
  }
  const dot = lower.lastIndexOf(".");
  const ext = dot > 0 ? lower.slice(dot + 1) : "";
  if (!ALLOWED_PACKAGE_EXTENSIONS.includes(ext)) {
    return `file type ".${ext || "(none)"}" is not allowed in a game package`;
  }
  return null;
}

export function isProtectedPackagePath(path: string): boolean {
  const lower = path.toLowerCase();
  return PROTECTED_PACKAGE_PATHS.some((p) => lower.includes(p));
}

// ---------------------------------------------------------------------------
// Versions (semver-ish: x.y.z with optional -prerelease)
// ---------------------------------------------------------------------------

export interface ParsedVersion {
  major: number; minor: number; patch: number; prerelease: string;
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function parseVersion(v: unknown): ParsedVersion | null {
  if (typeof v !== "string") return null;
  const m = VERSION_RE.exec(v.trim());
  if (!m) return null;
  return {
    major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]),
    prerelease: m[4] ?? "",
  };
}

export function isValidVersion(v: unknown): boolean {
  return parseVersion(v) !== null;
}

/** -1 when a<b, 0 when equal, 1 when a>b. Throws on unparseable input. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`Cannot compare invalid versions: "${a}" vs "${b}"`);
  for (const key of ["major", "minor", "patch"] as const) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  // A release outranks any of its prereleases (1.0.0 > 1.0.0-beta).
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === "") return 1;
  if (pb.prerelease === "") return -1;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

/** True when `candidate` is a strictly newer version than `current`. */
export function isNewerVersion(candidate: string, current: string | null): boolean {
  if (!isValidVersion(candidate)) return false;
  if (current === null || !isValidVersion(current)) return true;
  return compareVersions(candidate, current) > 0;
}

/**
 * Engine compatibility range check. Supported grammar (space-separated AND):
 *   ">=0.1.0"  "<2.0.0"  "<=1.2.3"  ">0.9.0"  "=1.0.0"  "1.0.0" (exact)
 *   "^1.2.3" (>=1.2.3 <2.0.0; ^0.2.3 => <0.3.0)  "~1.2.3" (>=1.2.3 <1.3.0)
 */
export function satisfiesEngineRange(range: unknown, engineVersion = ENGINE_VERSION): boolean {
  if (typeof range !== "string" || range.trim() === "") return false;
  if (!isValidVersion(engineVersion)) return false;
  for (const term of range.trim().split(/\s+/)) {
    if (!satisfiesTerm(term, engineVersion)) return false;
  }
  return true;
}

function satisfiesTerm(term: string, engineVersion: string): boolean {
  const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(term);
  if (!m || !isValidVersion(m[2])) return false;
  const op = m[1] ?? "=";
  const target = m[2];
  const cmp = compareVersions(engineVersion, target);
  switch (op) {
    case "=": return cmp === 0;
    case ">": return cmp > 0;
    case ">=": return cmp >= 0;
    case "<": return cmp < 0;
    case "<=": return cmp <= 0;
    case "~": {
      const t = parseVersion(target)!;
      return cmp >= 0 && compareVersions(engineVersion, `${t.major}.${t.minor + 1}.0`) < 0;
    }
    case "^": {
      const t = parseVersion(target)!;
      const ceiling = t.major > 0
        ? `${t.major + 1}.0.0`
        : t.minor > 0 ? `0.${t.minor + 1}.0` : `0.0.${t.patch + 1}`;
      return cmp >= 0 && compareVersions(engineVersion, ceiling) < 0;
    }
    default: return false;
  }
}

// ---------------------------------------------------------------------------
// Immutable R2 keys
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * Immutable object key for a published/processing package version.
 * A (gameId, version) pair maps to exactly one key forever: updates are new
 * versions under new keys, never overwrites of the live package.
 */
export function buildPackageR2Key(gameId: string, version: string): string {
  if (!ID_RE.test(gameId)) throw new Error(`Invalid gameId for R2 key: "${gameId}"`);
  if (!isValidVersion(version)) throw new Error(`Invalid version for R2 key: "${version}"`);
  return `games/${gameId}/versions/${version}/package.gvpkg`;
}

export function buildThumbnailR2Key(gameId: string, extension: string): string {
  if (!ID_RE.test(gameId)) throw new Error(`Invalid gameId for R2 key: "${gameId}"`);
  const ext = extension.toLowerCase().replace(/^\./, "");
  if (!["png", "jpg", "jpeg", "webp"].includes(ext)) {
    throw new Error(`Invalid thumbnail extension: "${extension}"`);
  }
  return `games/${gameId}/thumbnail.${ext}`;
}

// ---------------------------------------------------------------------------
// Validation shared by build + parse
// ---------------------------------------------------------------------------

export interface ValidateOptions {
  limits?: Partial<PackageLimits>;
  engineVersion?: string;
}

function resolveLimits(opts?: ValidateOptions): PackageLimits {
  return { ...DEFAULT_PACKAGE_LIMITS, ...(opts?.limits ?? {}) };
}

/**
 * Validate a manifest plus a path->bytes file set. This is the rule set both
 * buildPackage (before serializing) and parsePackage (after hash checks) use.
 */
export function validatePackageContents(
  manifest: unknown,
  files: Map<string, Uint8Array>,
  opts?: ValidateOptions,
): ValidationReport {
  const limits = resolveLimits(opts);
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const err = (code: string, message: string, path?: string) =>
    errors.push(path ? { code, message, path } : { code, message });
  const warn = (code: string, message: string, path?: string) =>
    warnings.push(path ? { code, message, path } : { code, message });

  for (const problem of validateManifest(manifest)) {
    err("manifest", problem);
  }
  const m = (typeof manifest === "object" && manifest !== null)
    ? manifest as Partial<GameManifest> : {};

  if (typeof m.version === "string" && m.version !== "" && !isValidVersion(m.version)) {
    err("version", `Manifest version "${m.version}" is not a valid x.y.z version`);
  }
  if (typeof m.engineCompatibility === "string" && m.engineCompatibility !== "") {
    const engine = opts?.engineVersion ?? ENGINE_VERSION;
    if (!satisfiesEngineRange(m.engineCompatibility, engine)) {
      err(
        "engine-compatibility",
        `Package requires engine "${m.engineCompatibility}" but this platform runs engine ${engine}`,
      );
    }
  }
  if (Array.isArray(m.permissions)) {
    for (const permission of m.permissions) {
      if (typeof permission === "string" &&
          !(ALL_SDK_PERMISSIONS as readonly string[]).includes(permission)) {
        err("permission", `Unknown or protected SDK permission requested: "${permission}"`);
      }
    }
  }
  if (typeof m.maxPlayers === "number" && m.maxPlayers > PLATFORM.maxPlayersPerRoom) {
    err("max-players", `maxPlayers exceeds the platform limit of ${PLATFORM.maxPlayersPerRoom}`);
  }

  if (files.size === 0) err("empty", "Package contains no files");
  if (files.size > limits.maxFiles) {
    err("too-many-files", `Package has ${files.size} files; the limit is ${limits.maxFiles}`);
  }

  let total = 0;
  const seenLower = new Map<string, string>();
  for (const [path, bytes] of files) {
    const problem = packagePathProblem(path);
    if (problem) err("unsafe-path", `${path}: ${problem}`, path);
    const lower = path.toLowerCase();
    const previous = seenLower.get(lower);
    if (previous !== undefined && previous !== path) {
      err("duplicate-path", `Paths "${previous}" and "${path}" collide case-insensitively`, path);
    }
    seenLower.set(lower, path);
    total += bytes.length;
    if (bytes.length > limits.maxSingleFileBytes) {
      err(
        "file-too-large",
        `${path} is ${bytes.length} bytes; the single-file limit is ${limits.maxSingleFileBytes}`,
        path,
      );
    }
    if (bytes.length === 0) warn("empty-file", `${path} is empty`, path);
    if (lower.endsWith(".js")) {
      const source = new TextDecoder().decode(bytes);
      const result = validateScript(source);
      for (const p of result.problems) {
        err("script", `${path}: ${p.message}`, path);
      }
    }
  }
  if (total > limits.maxTotalBytes) {
    err("package-too-large", `Package files total ${total} bytes; the limit is ${limits.maxTotalBytes}`);
  }

  if (typeof m.entryScene === "string" && m.entryScene !== "" && !files.has(m.entryScene)) {
    err("missing-entry-scene", `Entry scene "${m.entryScene}" is not in the package`, m.entryScene);
  }
  if (Array.isArray(m.assets)) {
    for (const asset of m.assets) {
      if (typeof asset === "string" && !files.has(asset)) {
        err("missing-asset", `Manifest asset "${asset}" is not in the package`, asset);
      }
    }
  }

  // A bundled gameverse.json must agree with the container manifest.
  const bundled = files.get("gameverse.json");
  if (bundled) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bundled)) as Partial<GameManifest>;
      if (parsed.gameId !== m.gameId || parsed.version !== m.version) {
        err("manifest-mismatch", "gameverse.json gameId/version do not match the package manifest");
      }
    } catch {
      err("manifest-mismatch", "gameverse.json is not valid JSON", "gameverse.json");
    }
  }

  const referenced = new Set<string>([
    ...(typeof m.entryScene === "string" ? [m.entryScene] : []),
    ...(Array.isArray(m.assets) ? m.assets.filter((a): a is string => typeof a === "string") : []),
    "gameverse.json",
  ]);
  for (const path of files.keys()) {
    if (!referenced.has(path) && !path.toLowerCase().endsWith(".js")) {
      warn("unreferenced-file", `${path} is not referenced by the manifest`, path);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

// ---------------------------------------------------------------------------
// Build / parse
// ---------------------------------------------------------------------------

function toBytes(value: Uint8Array | string): Uint8Array {
  return typeof value === "string" ? new TextEncoder().encode(value) : value;
}

/**
 * Build a deterministic .gvpkg container. Throws PackageValidationError when
 * the contents fail validation — an invalid package is never serialized.
 */
export async function buildPackage(
  files: Map<string, Uint8Array | string>,
  manifest: GameManifest,
  opts?: ValidateOptions,
): Promise<BuiltPackage> {
  const normalized = new Map<string, Uint8Array>();
  for (const [path, value] of files) normalized.set(path, toBytes(value));

  const report = validatePackageContents(manifest, normalized, opts);
  if (!report.ok) throw new PackageValidationError(report);

  const paths = [...normalized.keys()].sort();
  const fileMeta: PackageFileMeta[] = [];
  const entries: unknown[] = [];
  let totalFileBytes = 0;
  for (const path of paths) {
    const bytes = normalized.get(path)!;
    const sha256 = await sha256Hex(bytes);
    fileMeta.push({ path, size: bytes.length, sha256 });
    totalFileBytes += bytes.length;
    entries.push({ path, size: bytes.length, sha256, contentBase64: bytesToBase64(bytes) });
  }

  const container =
    `{"format":${JSON.stringify(PACKAGE_FORMAT)},` +
    `"formatVersion":${PACKAGE_FORMAT_VERSION},` +
    `"manifest":${stableStringify(manifest)},` +
    `"files":${stableStringify(entries)}}`;
  const bytes = new TextEncoder().encode(container);
  return {
    bytes,
    sha256: await sha256Hex(bytes),
    manifest,
    files: fileMeta,
    totalFileBytes,
    report,
  };
}

/**
 * Parse and fully verify a .gvpkg container. Never throws on bad input:
 * every problem lands in the returned report so the queue consumer can store
 * it on the version row and reject the upload with reasons.
 */
export async function parsePackage(
  input: Uint8Array | string,
  opts?: ValidateOptions,
): Promise<ParsedPackage> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const files = new Map<string, Uint8Array>();
  const fileMeta: PackageFileMeta[] = [];
  const fail = (manifest: GameManifest | null): ParsedPackage => ({
    ok: false,
    report: { ok: false, errors, warnings },
    manifest,
    files,
    fileMeta,
    totalFileBytes: fileMeta.reduce((n, f) => n + f.size, 0),
  });

  let container: Record<string, unknown>;
  try {
    const text = typeof input === "string" ? input : new TextDecoder().decode(input);
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) throw new Error("not an object");
    container = parsed as Record<string, unknown>;
  } catch {
    errors.push({ code: "unparseable", message: "Package is not a valid GameVerse package container" });
    return fail(null);
  }

  if (container.format !== PACKAGE_FORMAT) {
    errors.push({ code: "format", message: `Package format must be "${PACKAGE_FORMAT}"` });
  }
  if (container.formatVersion !== PACKAGE_FORMAT_VERSION) {
    errors.push({
      code: "format-version",
      message: `Unsupported package formatVersion ${String(container.formatVersion)}; expected ${PACKAGE_FORMAT_VERSION}`,
    });
  }
  const manifest = (typeof container.manifest === "object" && container.manifest !== null)
    ? container.manifest as GameManifest : null;
  if (!manifest) errors.push({ code: "manifest", message: "Package has no manifest" });

  const rawFiles = Array.isArray(container.files) ? container.files : null;
  if (!rawFiles) {
    errors.push({ code: "files", message: "Package file list is missing" });
    return fail(manifest);
  }

  const seen = new Set<string>();
  for (const raw of rawFiles) {
    const entry = (typeof raw === "object" && raw !== null)
      ? raw as Record<string, unknown> : {};
    const path = typeof entry.path === "string" ? entry.path : "";
    if (seen.has(path)) {
      errors.push({ code: "duplicate-path", message: `Duplicate file entry: ${path}`, path });
      continue;
    }
    seen.add(path);
    const problem = packagePathProblem(path);
    if (problem) {
      errors.push({ code: "unsafe-path", message: `${path}: ${problem}`, path });
      continue;
    }
    if (typeof entry.contentBase64 !== "string") {
      errors.push({ code: "missing-content", message: `${path} has no content`, path });
      continue;
    }
    const bytes = base64ToBytes(entry.contentBase64);
    if (!bytes) {
      errors.push({ code: "bad-encoding", message: `${path} content is not valid base64`, path });
      continue;
    }
    if (entry.size !== bytes.length) {
      errors.push({
        code: "size-mismatch",
        message: `${path} declares size ${String(entry.size)} but contains ${bytes.length} bytes`,
        path,
      });
      continue;
    }
    const actualHash = await sha256Hex(bytes);
    if (entry.sha256 !== actualHash) {
      errors.push({
        code: "hash-mismatch",
        message: `${path} failed SHA-256 verification (tampered or corrupted)`,
        path,
      });
      continue;
    }
    files.set(path, bytes);
    fileMeta.push({ path, size: bytes.length, sha256: actualHash });
  }

  if (manifest) {
    const contentReport = validatePackageContents(manifest, files, opts);
    // Path problems were already reported above with the same codes; keep
    // both only for non-path issues to avoid duplicate noise in the report.
    for (const e of contentReport.errors) {
      if (e.code !== "unsafe-path") errors.push(e);
    }
    warnings.push(...contentReport.warnings);
  }

  return {
    ok: errors.length === 0,
    report: { ok: errors.length === 0, errors, warnings },
    manifest,
    files,
    fileMeta,
    totalFileBytes: fileMeta.reduce((n, f) => n + f.size, 0),
  };
}
