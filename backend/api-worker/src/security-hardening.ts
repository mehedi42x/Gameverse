/**
 * Security Phase 8-11 + 14 backend helpers (pure, testable, no DB/CF APIs).
 *
 * Phase 8  package path traversal / file-type / signature validation
 * Phase 9  multiplayer anti-cheat risk scoring (server-authoritative input)
 * Phase 10 economy idempotency classification + ledger reconciliation
 * Phase 11 DB audit sanitising + retention planning (allowlisted SQL only)
 * Phase 14 security-event normalisation + aggregate risk scoring
 *
 * Everything here is deterministic given its inputs (time is injected), so
 * the admin endpoints in index.ts stay thin and these rules are unit-tested
 * without a database. Nothing here trusts client-supplied identity, amounts
 * or timestamps beyond what the caller already validated server-side.
 */

// ---------------------------------------------------------------------------
// Phase 8: package paths
// ---------------------------------------------------------------------------

/** Mirrors PROTECTED_PACKAGE_PATHS in packages/shared-types. */
export const PROTECTED_PACKAGE_SEGMENTS = [
  "character/", "characters/", "engine/", "protected/",
  "boy.glb", "girl.glb", "character-controller", "animation-library",
] as const;

export const MAX_PACKAGE_PATH_LENGTH = 512;
export const MAX_PACKAGE_FILES = 2000;
export const MAX_PACKAGE_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_PACKAGE_FILE_BYTES = 32 * 1024 * 1024;

/** Extension -> package file kind. Code/executables are never package files:
 *  game logic is Studio C compiled by the platform, not shipped binaries. */
export const PACKAGE_FILE_KINDS: Record<string, string> = {
  json: "data", scene: "scene", txt: "data",
  glb: "model", gltf: "model", obj: "model", fbx: "model",
  png: "texture", jpg: "texture", jpeg: "texture", webp: "texture",
  wav: "audio", mp3: "audio", ogg: "audio",
};
export const BLOCKED_PACKAGE_EXTENSIONS = new Set([
  "exe", "dll", "so", "dylib", "apk", "aab", "ipa", "com", "bat", "cmd",
  "sh", "ps1", "js", "mjs", "cjs", "ts", "tsx", "jsx", "html", "htm",
  "wasm", "zip", "tar", "gz", "7z", "rar", "jar", "class", "py", "rb",
  "php", "c", "h", "cpp", "hpp", "cs", "dex", "elf", "bin", "msi", "dmg",
]);

export type PackagePathResult =
  | { ok: true; normalized: string; kind: string }
  | { ok: false; reason: string };

/**
 * Validate one package-relative path. Rejects traversal in every spelling we
 * can be handed: `..` segments, backslashes, absolute/drive/UNC paths, URL
 * schemes, NUL/control chars, and percent-encoded separators or dots
 * (single or double encoded). A valid path is returned normalised
 * (forward slashes, no leading `./`, no empty/`.` segments) — callers must
 * store/use the normalised form, never the raw client string.
 */
export function validatePackagePath(input: unknown): PackagePathResult {
  if (typeof input !== "string" || input.length === 0) {
    return { ok: false, reason: "path must be a non-empty string" };
  }
  if (input.length > MAX_PACKAGE_PATH_LENGTH) {
    return { ok: false, reason: `path is over ${MAX_PACKAGE_PATH_LENGTH} characters` };
  }
  if (/[\u0000-\u001f\u007f]/.test(input)) {
    return { ok: false, reason: "path contains control characters" };
  }
  if (input.includes("\\")) return { ok: false, reason: "path must use forward slashes" };
  if (input.startsWith("/") || input.startsWith("//")) {
    return { ok: false, reason: "path must be package-relative, not absolute" };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)) {
    return { ok: false, reason: "path must not contain a drive or URL scheme" };
  }
  // Percent-encoding has no legitimate place in a package path; encoded
  // dots/slashes are the classic traversal bypass (%2e%2e%2f, %252e...).
  if (/%(?:2e|2f|5c|00)/i.test(input) || /%25(?:2e|2f|5c)/i.test(input)) {
    return { ok: false, reason: "path contains percent-encoded traversal" };
  }
  const segments = input.split("/");
  const clean: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") {
      if (seg === "" && clean.length > 0) {
        return { ok: false, reason: "path contains an empty segment" };
      }
      continue; // leading "./" only
    }
    if (seg === "..") return { ok: false, reason: "path traversal (..) is not allowed" };
    if (seg.length > 128) return { ok: false, reason: "path segment is over 128 characters" };
    if (/[<>:"|?*]/.test(seg)) return { ok: false, reason: `path segment has illegal characters: ${seg}` };
    if (seg.endsWith(".") || seg.endsWith(" ")) {
      return { ok: false, reason: "path segment must not end with a dot or space" };
    }
    clean.push(seg);
  }
  if (clean.length === 0) return { ok: false, reason: "path must name a file" };
  const normalized = clean.join("/");
  const lower = normalized.toLowerCase();
  if (PROTECTED_PACKAGE_SEGMENTS.some((p) => lower.includes(p))) {
    return { ok: false, reason: `Protected platform asset may not be replaced: ${normalized}` };
  }
  const file = clean[clean.length - 1];
  const dot = file.lastIndexOf(".");
  const ext = dot > 0 ? file.slice(dot + 1).toLowerCase() : "";
  if (!ext) return { ok: false, reason: `package file needs an extension: ${normalized}` };
  if (BLOCKED_PACKAGE_EXTENSIONS.has(ext)) {
    return { ok: false, reason: `.${ext} files are code/executables and may not ship in a package` };
  }
  const kind = PACKAGE_FILE_KINDS[ext];
  if (!kind) {
    return { ok: false, reason: `unsupported package file type .${ext} (${normalized})` };
  }
  return { ok: true, normalized, kind };
}

export interface PackageFileEntry {
  path: unknown; size?: unknown; contentType?: unknown;
}

/** Validate a whole package file list: per-path rules plus duplicates
 *  (case-insensitive, so `A.png`/`a.png` cannot collide on extraction),
 *  file count, and per-file/total size caps. Returns all problems. */
export function validatePackageFileList(
  files: unknown,
  opts: { maxFiles?: number; maxTotalBytes?: number; maxFileBytes?: number } = {},
): { ok: boolean; problems: string[]; totalBytes: number; normalized: string[] } {
  const problems: string[] = [];
  const normalized: string[] = [];
  let totalBytes = 0;
  if (!Array.isArray(files)) {
    return { ok: false, problems: ["package files must be an array"], totalBytes: 0, normalized };
  }
  const maxFiles = opts.maxFiles ?? MAX_PACKAGE_FILES;
  const maxTotal = opts.maxTotalBytes ?? MAX_PACKAGE_TOTAL_BYTES;
  const maxFile = opts.maxFileBytes ?? MAX_PACKAGE_FILE_BYTES;
  if (files.length > maxFiles) problems.push(`package has over ${maxFiles} files`);
  const seen = new Map<string, string>();
  for (const raw of files.slice(0, maxFiles)) {
    const entry = (typeof raw === "string" ? { path: raw } : raw) as PackageFileEntry | null;
    if (!entry || typeof entry !== "object") { problems.push("package file entry must be an object or path string"); continue; }
    const r = validatePackagePath(entry.path);
    if (!r.ok) { problems.push(r.reason); continue; }
    const key = r.normalized.toLowerCase();
    if (seen.has(key)) problems.push(`duplicate package path: ${r.normalized}`);
    seen.set(key, r.normalized);
    normalized.push(r.normalized);
    if (entry.size !== undefined) {
      if (typeof entry.size !== "number" || !Number.isInteger(entry.size) || entry.size < 0) {
        problems.push(`package file size must be a non-negative integer: ${r.normalized}`);
      } else {
        if (entry.size > maxFile) problems.push(`package file is over ${maxFile} bytes: ${r.normalized}`);
        totalBytes += entry.size;
      }
    }
    if (entry.contentType !== undefined && typeof entry.contentType === "string") {
      const ctProblem = contentTypeMismatch(r.normalized, entry.contentType);
      if (ctProblem) problems.push(ctProblem);
    }
  }
  if (totalBytes > maxTotal) problems.push(`package is over ${maxTotal} bytes in total`);
  return { ok: problems.length === 0, problems, totalBytes, normalized };
}

const EXT_CONTENT_TYPES: Record<string, string[]> = {
  json: ["application/json"], scene: ["application/json", "application/octet-stream"],
  txt: ["text/plain"], glb: ["model/gltf-binary", "application/octet-stream"],
  gltf: ["model/gltf+json", "application/json"], obj: ["text/plain", "application/octet-stream"],
  fbx: ["application/octet-stream"], png: ["image/png"],
  jpg: ["image/jpeg"], jpeg: ["image/jpeg"], webp: ["image/webp"],
  wav: ["audio/wav", "audio/x-wav"], mp3: ["audio/mpeg"], ogg: ["audio/ogg"],
};

/** Declared Content-Type must agree with the extension (parameters ignored). */
export function contentTypeMismatch(path: string, contentType: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const allowed = EXT_CONTENT_TYPES[ext];
  if (!allowed) return `unsupported package file type .${ext}`;
  const declared = contentType.split(";")[0].trim().toLowerCase();
  if (!declared) return null;
  return allowed.includes(declared)
    ? null
    : `content-type ${declared} does not match .${ext} file ${path}`;
}

// ---------------------------------------------------------------------------
// Phase 8: magic-byte type sniffing (extension alone is never trusted)
// ---------------------------------------------------------------------------

export type SniffedType =
  | "png" | "jpeg" | "webp" | "glb" | "wav" | "ogg" | "mp3"
  | "json" | "text" | "zip" | "executable" | "unknown";

export function sniffFileType(bytes: Uint8Array): SniffedType {
  const b = bytes;
  const ascii = (off: number, s: string) =>
    b.length >= off + s.length && [...s].every((c, i) => b[off + i] === c.charCodeAt(0));
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, "PNG")) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  if (ascii(0, "RIFF") && ascii(8, "WAVE")) return "wav";
  if (ascii(0, "glTF")) return "glb";
  if (ascii(0, "OggS")) return "ogg";
  if (ascii(0, "ID3") || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "mp3";
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return "zip";
  if (ascii(0, "MZ") || (b.length >= 4 && b[0] === 0x7f && ascii(1, "ELF"))) return "executable";
  // Text formats: skip BOM/whitespace, then JSON opener or printable text.
  let i = (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) ? 3 : 0;
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++;
  if (i < b.length && (b[i] === 0x7b || b[i] === 0x5b)) return "json"; // { [
  if (b.length > 0 && b.subarray(0, Math.min(b.length, 512))
    .every((c) => c === 0x09 || c === 0x0a || c === 0x0d || (c >= 0x20 && c !== 0x7f))) {
    return "text";
  }
  return "unknown";
}

const EXT_SNIFFED: Record<string, SniffedType[]> = {
  png: ["png"], jpg: ["jpeg"], jpeg: ["jpeg"], webp: ["webp"],
  glb: ["glb"], gltf: ["json"], obj: ["text"], fbx: ["text", "unknown"],
  wav: ["wav"], mp3: ["mp3"], ogg: ["ogg"],
  json: ["json"], scene: ["json"], txt: ["text", "json"],
};

/** Path + declared type + actual bytes must all agree. Executable/zip
 *  payloads are rejected whatever the extension claims. */
export function validatePackageFileBytes(
  path: unknown, bytes: Uint8Array, contentType?: string,
): { ok: boolean; reason?: string; sniffed: SniffedType; normalized?: string } {
  const sniffed = sniffFileType(bytes);
  const r = validatePackagePath(path);
  if (!r.ok) return { ok: false, reason: r.reason, sniffed };
  if (bytes.length === 0) return { ok: false, reason: `empty package file: ${r.normalized}`, sniffed };
  if (bytes.length > MAX_PACKAGE_FILE_BYTES) {
    return { ok: false, reason: `package file is over ${MAX_PACKAGE_FILE_BYTES} bytes: ${r.normalized}`, sniffed };
  }
  if (sniffed === "executable" || sniffed === "zip") {
    return { ok: false, reason: `${r.normalized} contains ${sniffed} data, not a package asset`, sniffed };
  }
  if (contentType) {
    const m = contentTypeMismatch(r.normalized, contentType);
    if (m) return { ok: false, reason: m, sniffed };
  }
  const ext = r.normalized.split(".").pop()?.toLowerCase() ?? "";
  const expected = EXT_SNIFFED[ext] ?? [];
  if (!expected.includes(sniffed)) {
    return { ok: false, sniffed, normalized: r.normalized,
      reason: `${r.normalized} claims .${ext} but its bytes look like ${sniffed}` };
  }
  if (sniffed === "json" && (ext === "json" || ext === "scene" || ext === "gltf")) {
    try { JSON.parse(new TextDecoder().decode(bytes)); }
    catch { return { ok: false, sniffed, normalized: r.normalized,
      reason: `${r.normalized} is not valid JSON` }; }
  }
  return { ok: true, sniffed, normalized: r.normalized };
}

// ---------------------------------------------------------------------------
// Phase 8: content hash + HMAC package signature verification
// (same scheme packageSignature() in index.ts produces: HMAC-SHA256 over
//  the hex content hash, hex-encoded — so old signatures still verify.)
// ---------------------------------------------------------------------------

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function constantTimeEqual(a: string, b: string): boolean {
  // Length is not secret for fixed-size hex digests; content compare is
  // branch-free over the longer input so timing leaks no prefix.
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i % Math.max(1, a.length)) || 0)
      ^ (b.charCodeAt(i % Math.max(1, b.length)) || 0);
  }
  return diff === 0;
}

export async function sha256HexBytes(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export async function verifyContentHash(
  data: string | Uint8Array, expectedHash: unknown,
): Promise<boolean> {
  if (typeof expectedHash !== "string" || !SHA256_HEX_RE.test(expectedHash.toLowerCase())) {
    return false;
  }
  return constantTimeEqual(await sha256HexBytes(data), expectedHash.toLowerCase());
}

export async function signPackageHash(secret: string, contentHash: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(contentHash));
  return [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Fail closed: no secret, malformed hash/signature, or mismatch = invalid.
 *  (When no secret is configured the platform serves unsigned packages and
 *  must not claim signature verification happened — hence `false`, and the
 *  caller decides whether unsigned is acceptable in its context.) */
export async function verifyPackageSignature(
  secret: string | undefined | null, contentHash: unknown, signature: unknown,
): Promise<boolean> {
  if (!secret) return false;
  if (typeof contentHash !== "string" || !SHA256_HEX_RE.test(contentHash)) return false;
  if (typeof signature !== "string" || !SHA256_HEX_RE.test(signature.toLowerCase())) return false;
  const expected = await signPackageHash(secret, contentHash);
  return constantTimeEqual(expected, signature.toLowerCase());
}

// ---------------------------------------------------------------------------
// Phase 9: multiplayer anti-cheat risk scoring
// ---------------------------------------------------------------------------

export const ANTI_CHEAT_WEIGHTS: Record<string, number> = {
  teleport_or_speed: 25, vertical_speed: 18, out_of_bounds: 20,
  rate_limited: 8, stale_sequence: 4, chat_rate_limited: 3,
  malformed_packet: 10, not_in_room: 2,
};
export type RiskLevel = "low" | "medium" | "high" | "critical";
export type AntiCheatAction = "allow" | "watch" | "correct" | "kick" | "review";

export interface AntiCheatInput {
  /** Violation counts by RoomCore reject reason. */
  violations: Record<string, number>;
  acceptedMoves?: number;
  /** Seconds in room; short sessions with many violations score higher. */
  sessionSeconds?: number;
}
export interface AntiCheatRisk {
  score: number; // 0..100
  level: RiskLevel;
  action: AntiCheatAction;
  totalViolations: number;
  breakdown: Record<string, number>; // reason -> points contributed
}

/**
 * Score from server-observed violations only. A couple of corrections from
 * lag stay "low/watch"; repeated teleports saturate to critical/kick.
 * Ratio matters: 3 teleports in 10 accepted moves is far worse than 3 in
 * 10,000. This recommends an action — banning stays a human/admin decision.
 */
export function scoreAntiCheatRisk(input: AntiCheatInput): AntiCheatRisk {
  const breakdown: Record<string, number> = {};
  let raw = 0, totalViolations = 0;
  for (const [reason, countRaw] of Object.entries(input.violations ?? {})) {
    const count = Number.isFinite(countRaw) ? Math.max(0, Math.floor(countRaw)) : 0;
    if (!count) continue;
    totalViolations += count;
    const weight = ANTI_CHEAT_WEIGHTS[reason] ?? 5;
    // Diminishing per-repeat so one burst cannot alone max the score,
    // but sustained cheating still saturates: w * (1 + ln(count)).
    const points = weight * (1 + Math.log(count));
    breakdown[reason] = Math.round(points * 10) / 10;
    raw += points;
  }
  const accepted = Math.max(0, Math.floor(input.acceptedMoves ?? 0));
  const ratio = totalViolations / Math.max(1, accepted + totalViolations);
  if (totalViolations >= 3 && ratio > 0.2) raw *= 1 + ratio; // mostly-cheating traffic
  const session = input.sessionSeconds;
  if (session !== undefined && Number.isFinite(session) && session >= 0
      && session < 60 && totalViolations >= 5) raw *= 1.25; // instant abuse
  const score = Math.max(0, Math.min(100, Math.round(raw)));
  const level: RiskLevel = score >= 85 ? "critical" : score >= 60 ? "high"
    : score >= 30 ? "medium" : "low";
  const action: AntiCheatAction = score >= 85 ? "kick" : score >= 60 ? "review"
    : score >= 30 ? "correct" : score >= 10 ? "watch" : "allow";
  return { score, level, action, totalViolations, breakdown };
}

// ---------------------------------------------------------------------------
// Phase 10: economy idempotency + reconciliation
// ---------------------------------------------------------------------------

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/;
export function validateIdempotencyKey(key: unknown): string | null {
  if (typeof key !== "string" || !IDEMPOTENCY_KEY_RE.test(key)) {
    return "Idempotency key must be 8-200 chars of letters, numbers, . _ : -";
  }
  return null;
}

/** Stable JSON: object keys sorted at every depth, so the same logical
 *  payload always fingerprints identically regardless of key order.
 *  Non-finite numbers / bigint / functions throw instead of silently
 *  collapsing distinct payloads onto one fingerprint. */
export function canonicalStringify(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number in payload");
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`;
  }
  throw new Error(`unsupported value in payload: ${typeof value}`);
}

/** Fingerprint binds a key to actor + operation + exact payload, so reusing
 *  a key for a different amount/recipient is a conflict, not a replay. */
export async function idempotencyFingerprint(
  actorId: string, operation: string, payload: unknown,
): Promise<string> {
  return sha256HexBytes(`${actorId}\n${operation}\n${canonicalStringify(payload)}`);
}

export interface IdempotencyRecord {
  key: string; user_id?: string; actorId?: string;
  operation: string; fingerprint?: string | null;
}
export type IdempotencyDecision =
  | { decision: "new" }
  | { decision: "replay" }
  | { decision: "conflict"; reason: string };

export function classifyIdempotency(
  existing: IdempotencyRecord | null | undefined,
  incoming: { actorId: string; operation: string; fingerprint?: string | null },
): IdempotencyDecision {
  if (!existing) return { decision: "new" };
  const owner = existing.actorId ?? existing.user_id;
  if (owner !== undefined && owner !== incoming.actorId) {
    return { decision: "conflict", reason: "Idempotency key already used by another account" };
  }
  if (existing.operation !== incoming.operation) {
    return { decision: "conflict", reason: "Idempotency key already used for another operation" };
  }
  // Legacy rows have no fingerprint: same actor+operation replays (the old
  // behaviour); once both sides carry one, a mismatch is a conflict.
  if (existing.fingerprint && incoming.fingerprint
      && !constantTimeEqual(existing.fingerprint, incoming.fingerprint)) {
    return { decision: "conflict", reason: "Idempotency key already used with a different payload" };
  }
  return { decision: "replay" };
}

export interface LedgerEntryLike {
  amount: unknown;
  balance_after?: unknown; balanceAfter?: unknown;
  idempotency_key?: unknown; idempotencyKey?: unknown;
}
export interface Reconciliation {
  ok: boolean;
  expected: number; // sum of ledger amounts
  actual: number;   // stored wallet balance
  difference: number; // actual - expected
  entries: number;
  issues: string[];
}

/**
 * Recompute a balance from its immutable ledger and check the chain:
 * integer amounts only, balance_after must equal the running sum, the
 * running balance may never go negative, and an idempotency key may appear
 * once. Any issue (or a wallet/ledger mismatch) means investigate — this
 * helper never "fixes" a balance; corrections are new ledger entries.
 */
export function reconcileLedger(
  entries: LedgerEntryLike[], walletBalance: unknown,
): Reconciliation {
  const issues: string[] = [];
  let expected = 0;
  const seenKeys = new Set<string>();
  entries.forEach((e, i) => {
    const amount = e?.amount;
    if (typeof amount !== "number" || !Number.isInteger(amount)) {
      issues.push(`entry ${i}: amount is not an integer`);
      return;
    }
    expected += amount;
    if (expected < 0) issues.push(`entry ${i}: running balance goes negative (${expected})`);
    const after = e.balance_after ?? e.balanceAfter;
    if (after !== undefined && after !== null && after !== expected) {
      issues.push(`entry ${i}: balance_after ${String(after)} != running sum ${expected}`);
    }
    const key = e.idempotency_key ?? e.idempotencyKey;
    if (typeof key === "string" && key) {
      if (seenKeys.has(key)) issues.push(`entry ${i}: duplicate idempotency key ${key}`);
      seenKeys.add(key);
    }
  });
  const actual = typeof walletBalance === "number" && Number.isInteger(walletBalance)
    ? walletBalance : NaN;
  if (Number.isNaN(actual)) issues.push("wallet balance is not an integer");
  const difference = Number.isNaN(actual) ? 0 : actual - expected;
  if (difference !== 0) issues.push(`wallet balance ${actual} != ledger sum ${expected}`);
  return { ok: issues.length === 0, expected, actual: Number.isNaN(actual) ? 0 : actual,
    difference, entries: entries.length, issues };
}

export function reconcileTotals(expected: number, actual: number):
  { ok: boolean; expected: number; actual: number; difference: number } {
  const e = Number.isFinite(expected) ? Math.trunc(expected) : 0;
  const a = Number.isFinite(actual) ? Math.trunc(actual) : 0;
  return { ok: e === a, expected: e, actual: a, difference: a - e };
}

// ---------------------------------------------------------------------------
// Phase 11: audit sanitising + retention
// ---------------------------------------------------------------------------

/** Audit/security detail must never become a secret store: strip control
 *  chars, redact token/password/secret-looking assignments and bearer
 *  tokens, and cap length. */
export function sanitizeAuditDetail(detail: unknown, maxLength = 500): string {
  let s = typeof detail === "string" ? detail : detail == null ? "" : String(detail);
  s = s.replace(/[\u0000-\u001f\u007f]/g, " ");
  s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  s = s.replace(/\b(password|passwd|secret|token|api[_-]?key|authorization|cookie|session)\b\s*[:=]\s*\S+/gi,
    "$1=[redacted]");
  s = s.replace(/\bgv_session=[^;\s]+/gi, "gv_session=[redacted]");
  return s.trim().slice(0, Math.max(0, maxLength));
}

export interface RetentionPolicy {
  table: string;
  column: string;
  retainDays: number;
  /** Extra static WHERE fragment (allowlisted here, never user input). */
  extraWhere?: string;
  reason: string;
}

/** Deletable-after-retention tables. Economy ledgers/audit and idempotency
 *  keys are deliberately absent: deleting them would break reconciliation
 *  and allow replayed spends. They are listed as protected below. */
export const RETENTION_POLICIES: readonly RetentionPolicy[] = [
  { table: "voice_signals", column: "created_at", retainDays: 1, reason: "SDP/ICE mailbox; delivered signals are already deleted" },
  { table: "voice_presence", column: "updated_at", retainDays: 1, reason: "stale lobby presence" },
  { table: "sessions", column: "expires_at", retainDays: 0, reason: "expired sessions" },
  { table: "password_reset_tokens", column: "expires_at", retainDays: 7, reason: "expired reset tokens" },
  { table: "login_attempts", column: "created_at", retainDays: 90, reason: "login abuse history" },
  { table: "game_download_sessions", column: "created_at", retainDays: 30, reason: "download session bookkeeping" },
  { table: "package_validation_logs", column: "created_at", retainDays: 180, reason: "package validation history" },
  { table: "security_events", column: "created_at", retainDays: 180, extraWhere: "severity != 'critical'", reason: "security events (critical kept longer, reviewed manually)" },
  { table: "code_scans", column: "created_at", retainDays: 365, reason: "C logic scan audit" },
  { table: "audit_logs", column: "created_at", retainDays: 730, reason: "admin audit trail" },
] as const;

export const RETENTION_PROTECTED_TABLES = [
  "gv_coin_ledger", "game_coin_ledger", "developer_earnings_ledger",
  "economy_audit_logs", "economy_idempotency_keys", "economy_reconciliation_records",
] as const;

/** SQLite `datetime('now')` format (UTC, space separator) so string
 *  comparison against stored created_at values is exact. */
export function retentionCutoff(retainDays: number, now = Date.now()): string {
  const days = Number.isFinite(retainDays) ? Math.max(0, retainDays) : 0;
  return new Date(now - days * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
}

export interface RetentionStatement {
  table: string; retainDays: number; cutoff: string; reason: string;
  sql: string; params: [string];
}

/** Build the retention plan. SQL is assembled only from the allowlisted
 *  policy constants above; the cutoff is always a bound parameter. */
export function buildRetentionPlan(now = Date.now()): {
  statements: RetentionStatement[];
  protectedTables: readonly string[];
} {
  const statements = RETENTION_POLICIES.map((p) => {
    const cutoff = retentionCutoff(p.retainDays, now);
    const where = `${p.column} < ?${p.extraWhere ? ` AND ${p.extraWhere}` : ""}`;
    return { table: p.table, retainDays: p.retainDays, cutoff, reason: p.reason,
      sql: `DELETE FROM ${p.table} WHERE ${where}`, params: [cutoff] as [string] };
  });
  return { statements, protectedTables: RETENTION_PROTECTED_TABLES };
}

// ---------------------------------------------------------------------------
// Phase 14: security events + aggregate risk
// ---------------------------------------------------------------------------

export const SECURITY_CATEGORIES = [
  "auth", "csrf", "package", "code_scan", "multiplayer", "economy",
  "admin", "rate_limit", "other",
] as const;
export const SECURITY_SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type SecurityCategory = typeof SECURITY_CATEGORIES[number];
export type SecuritySeverity = typeof SECURITY_SEVERITIES[number];

export interface SecurityEventInput {
  category: unknown; severity?: unknown; action: unknown;
  actorId?: unknown; targetType?: unknown; targetId?: unknown; detail?: unknown;
}
export interface NormalizedSecurityEvent {
  category: SecurityCategory; severity: SecuritySeverity; action: string;
  actorId: string | null; targetType: string | null; targetId: string | null;
  detail: string;
}

const cleanId = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 && v.length <= 128 && !/[\u0000-\u001f\u007f]/.test(v)
    ? v : null;

/** Normalise or reject (null) a security event. Unknown category/severity
 *  is rejected rather than silently bucketed, so admin filters stay honest. */
export function normalizeSecurityEvent(input: SecurityEventInput): NormalizedSecurityEvent | null {
  if (!(SECURITY_CATEGORIES as readonly unknown[]).includes(input.category)) return null;
  const severity = input.severity ?? "info";
  if (!(SECURITY_SEVERITIES as readonly unknown[]).includes(severity)) return null;
  if (typeof input.action !== "string" || !/^[a-z][a-z0-9_.-]{1,80}$/.test(input.action)) return null;
  return {
    category: input.category as SecurityCategory,
    severity: severity as SecuritySeverity,
    action: input.action,
    actorId: cleanId(input.actorId),
    targetType: cleanId(input.targetType),
    targetId: cleanId(input.targetId),
    detail: sanitizeAuditDetail(input.detail),
  };
}

const SEVERITY_POINTS: Record<string, number> = {
  info: 0, low: 2, medium: 6, high: 15, critical: 35,
};

/**
 * Aggregate platform risk from recent security events with a 7-day
 * half-life decay, so an old incident stops dominating the admin view.
 * Extra server-side signals (blocked code scans, open fraud flags, ledger
 * mismatch) fold in as counts. Score is capped at 100.
 */
export function scoreSecurityRisk(input: {
  events?: { severity: string; created_at?: string; createdAt?: string }[];
  blockedCodeScans?: number;
  openFraudFlags?: number;
  ledgerMismatch?: boolean;
  now?: number;
}): { score: number; level: RiskLevel; bySeverity: Record<string, number>; eventCount: number } {
  const now = input.now ?? Date.now();
  const bySeverity: Record<string, number> = {};
  let raw = 0;
  const events = input.events ?? [];
  for (const e of events) {
    const sev = (SECURITY_SEVERITIES as readonly string[]).includes(e.severity)
      ? e.severity : "info";
    bySeverity[sev] = (bySeverity[sev] ?? 0) + 1;
    const at = Date.parse((e.created_at ?? e.createdAt ?? "").replace(" ", "T") + 
      ((e.created_at ?? e.createdAt ?? "").includes("T") ? "" : "Z"));
    const ageDays = Number.isFinite(at) ? Math.max(0, (now - at) / 86_400_000) : 0;
    raw += (SEVERITY_POINTS[sev] ?? 0) * Math.pow(0.5, ageDays / 7);
  }
  const scans = Math.max(0, Math.floor(input.blockedCodeScans ?? 0));
  const fraud = Math.max(0, Math.floor(input.openFraudFlags ?? 0));
  raw += Math.min(30, scans * 5) + Math.min(30, fraud * 6);
  if (input.ledgerMismatch) raw += 40;
  const score = Math.max(0, Math.min(100, Math.round(raw)));
  const level: RiskLevel = score >= 85 ? "critical" : score >= 60 ? "high"
    : score >= 30 ? "medium" : "low";
  return { score, level, bySeverity, eventCount: events.length };
}
