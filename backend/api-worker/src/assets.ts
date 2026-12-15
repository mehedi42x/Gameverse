/**
 * Binary developer-asset pipeline (backend increment, migration 0017).
 *
 * Direct small uploads only: JSON { name, contentType?, dataBase64 },
 * decoded cap MAX_ASSET_BYTES (2MB) — larger files are refused with 413,
 * honestly, until a multipart/presigned flow exists. Bytes are stored in
 * the R2 PACKAGES bucket under assets/<gameId>/<sha256>-<basename> and
 * metadata in game_assets. Validation reuses security-hardening's
 * magic-byte sniffing (validatePackageFileBytes): path traversal,
 * executable/zip payloads and extension/content mismatches are rejected
 * whatever the client claims. Allowed: png/jpg/jpeg/webp (texture),
 * glb/gltf/obj (model), wav/mp3/ogg (audio). No code, no archives.
 */
import {
  validatePackageFileBytes, validatePackagePath, sha256HexBytes,
  type SniffedType,
} from "./security-hardening.ts";

export const MAX_ASSET_BYTES = 2 * 1024 * 1024;

export const ASSET_KINDS: Record<string, string> = {
  png: "texture", jpg: "texture", jpeg: "texture", webp: "texture",
  glb: "model", gltf: "model", obj: "model",
  wav: "audio", mp3: "audio", ogg: "audio",
};

/** Canonical content type per extension (what we store/serve). */
export const ASSET_CONTENT_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  webp: "image/webp",
  glb: "model/gltf-binary", gltf: "model/gltf+json", obj: "model/obj",
  wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg",
};

/** Declared types accepted as aliases of the canonical type. */
const CONTENT_TYPE_ALIASES: Record<string, string[]> = {
  jpg: ["image/jpg"], jpeg: ["image/jpg"],
  wav: ["audio/x-wav", "audio/wave"],
  mp3: ["audio/mp3"],
  obj: ["text/plain", "application/octet-stream"],
  gltf: ["application/json"],
};

export type AssetValidation =
  | {
      ok: true; name: string; basename: string; ext: string; kind: string;
      contentType: string; sniffed: SniffedType; sizeBytes: number;
    }
  | { ok: false; status: 400 | 413; reason: string };

/**
 * Validate asset metadata + bytes. `declaredContentType` may be omitted
 * or application/octet-stream (sniffed type wins); any other declared
 * type must match the extension's canonical type or a known alias.
 */
export function validateAssetUpload(input: {
  name: unknown;
  contentType?: unknown;
  bytes: Uint8Array;
  maxBytes?: number;
}): AssetValidation {
  const maxBytes = input.maxBytes ?? MAX_ASSET_BYTES;
  const path = validatePackagePath(input.name);
  if (!path.ok) return { ok: false, status: 400, reason: path.reason };
  const name = path.normalized;
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const kind = ASSET_KINDS[ext];
  if (!kind) {
    return { ok: false, status: 400,
      reason: `asset type .${ext || "(none)"} is not allowed; use one of: ${Object.keys(ASSET_KINDS).join(", ")}` };
  }
  if (input.bytes.length === 0) {
    return { ok: false, status: 400, reason: "asset is empty" };
  }
  if (input.bytes.length > maxBytes) {
    return { ok: false, status: 413,
      reason: `asset is over the ${maxBytes}-byte direct-upload limit; larger assets are not supported yet` };
  }
  let declared: string | null = null;
  if (input.contentType !== undefined && input.contentType !== null
    && input.contentType !== "") {
    if (typeof input.contentType !== "string"
      || input.contentType.length > 128) {
      return { ok: false, status: 400, reason: "contentType must be a string" };
    }
    declared = input.contentType.split(";")[0].trim().toLowerCase();
  }
  const canonical = ASSET_CONTENT_TYPES[ext];
  if (declared && declared !== "application/octet-stream"
    && declared !== canonical
    && !(CONTENT_TYPE_ALIASES[ext] ?? []).includes(declared)) {
    return { ok: false, status: 400,
      reason: `contentType ${declared} does not match .${ext} (${canonical})` };
  }
  // Magic bytes must agree with the extension; executables/zips rejected.
  const sniff = validatePackageFileBytes(name, input.bytes);
  if (!sniff.ok) return { ok: false, status: 400, reason: sniff.reason ?? "asset bytes rejected" };
  // Text model formats get one structural check beyond "is text/JSON".
  if (ext === "gltf") {
    try {
      const doc = JSON.parse(new TextDecoder().decode(input.bytes)) as unknown;
      const asset = (doc as { asset?: unknown } | null)?.asset;
      if (!doc || typeof doc !== "object" || Array.isArray(doc)
        || !asset || typeof asset !== "object") {
        return { ok: false, status: 400,
          reason: "gltf asset must be a JSON object with an \"asset\" block" };
      }
    } catch {
      return { ok: false, status: 400, reason: "gltf asset is not valid JSON" };
    }
  }
  if (ext === "obj") {
    const text = new TextDecoder().decode(
      input.bytes.subarray(0, Math.min(input.bytes.length, 8192)));
    const looksObj = text.split(/\r?\n/).some((line) =>
      /^(v|vn|vt|f|o|g|s|mtllib|usemtl)\s/.test(line.trim())
      || line.trim().startsWith("#"));
    if (!looksObj) {
      return { ok: false, status: 400,
        reason: "obj asset does not look like Wavefront OBJ text" };
    }
  }
  return {
    ok: true,
    name,
    basename: name.split("/").pop() ?? name,
    ext,
    kind,
    contentType: canonical,
    sniffed: sniff.sniffed,
    sizeBytes: input.bytes.length,
  };
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Strict base64 decode with a decoded-size cap checked BEFORE decoding
 * (so an oversized payload is a cheap 413, not a big allocation).
 * Whitespace/newlines in the payload are tolerated.
 */
export function decodeBase64Asset(
  dataBase64: unknown, maxBytes = MAX_ASSET_BYTES,
): { ok: true; bytes: Uint8Array } | { ok: false; status: 400 | 413; reason: string } {
  if (typeof dataBase64 !== "string" || dataBase64.length === 0) {
    return { ok: false, status: 400, reason: "dataBase64 is required" };
  }
  const compact = dataBase64.replace(/\s+/g, "");
  if (!BASE64_RE.test(compact) || compact.length % 4 !== 0) {
    return { ok: false, status: 400, reason: "dataBase64 is not valid base64" };
  }
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  const decodedBytes = (compact.length / 4) * 3 - padding;
  if (decodedBytes > maxBytes) {
    return { ok: false, status: 413,
      reason: `asset is over the ${maxBytes}-byte direct-upload limit; larger assets are not supported yet` };
  }
  try {
    const bin = atob(compact);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { ok: true, bytes };
  } catch {
    return { ok: false, status: 400, reason: "dataBase64 is not valid base64" };
  }
}

export async function assetSha256(bytes: Uint8Array): Promise<string> {
  return sha256HexBytes(bytes);
}

/** R2 key: content-addressed, game-scoped, traversal-proof segments. */
export function assetR2Key(gameId: string, sha256: string, basename: string): string {
  const safeBase = basename.replace(/[^A-Za-z0-9._-]/g, "_");
  return `assets/${encodeURIComponent(gameId)}/${sha256}-${safeBase}`;
}

export interface GameAssetRow {
  id: string;
  game_id: string;
  developer_id: string;
  name: string;
  kind: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  r2_key: string;
  created_at: string;
}

export function publicAsset(r: GameAssetRow) {
  return {
    id: r.id,
    gameId: r.game_id,
    name: r.name,
    kind: r.kind,
    contentType: r.content_type,
    sizeBytes: r.size_bytes,
    sha256: r.sha256,
    r2Key: r.r2_key,
    createdAt: r.created_at,
  };
}

// ---------------------------------------------------------------------------
// Asset references from published scenes / package manifests.
//
// A developer deploy may reference already-uploaded game_assets from
// `manifest.assetRefs` and/or `scene.assetRefs`: an array of
// { assetId?, sha256?, name? } with at least one of assetId/sha256.
// References are validated at deploy AND publish against game_assets:
// the row must exist, belong to the SAME game (foreign or unknown refs
// are rejected, never silently dropped), and id/sha256/name must agree
// when several are given. The runtime then downloads bytes from
// GET /api/games/:gameId/assets/:assetId/download and verifies them
// against the sha256 in the ref / x-content-sha256 header.
// ---------------------------------------------------------------------------

export const MAX_ASSET_REFS = 200;
const SHA256_RE = /^[0-9a-f]{64}$/;

export interface AssetRef {
  assetId: string | null;
  sha256: string | null;
  name: string | null;
}

export interface ResolvedAssetRef extends AssetRef {
  assetId: string;
  sha256: string;
  name: string;
  kind: string;
  contentType: string;
  sizeBytes: number;
  downloadUrl: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Extract + shape-validate assetRefs from a manifest and/or scene
 * object (either may be null/undefined). Additive: absent assetRefs
 * means no references and existing deploys are unaffected.
 */
export function extractAssetRefs(
  manifest: unknown, scene: unknown,
): { ok: true; refs: AssetRef[] } | { ok: false; reason: string } {
  const refs: AssetRef[] = [];
  const seen = new Set<string>();
  for (const [label, doc] of [["manifest", manifest], ["scene", scene]] as const) {
    if (!isRecord(doc) || doc.assetRefs === undefined) continue;
    if (!Array.isArray(doc.assetRefs)) {
      return { ok: false, reason: `${label}.assetRefs must be an array` };
    }
    if (doc.assetRefs.length > MAX_ASSET_REFS) {
      return { ok: false,
        reason: `${label}.assetRefs has over ${MAX_ASSET_REFS} entries` };
    }
    for (const [i, raw] of doc.assetRefs.entries()) {
      const at = `${label}.assetRefs[${i}]`;
      if (!isRecord(raw)) return { ok: false, reason: `${at} must be an object` };
      const assetId = raw.assetId ?? raw.id ?? null;
      const sha256 = typeof raw.sha256 === "string"
        ? raw.sha256.toLowerCase() : raw.sha256 ?? null;
      const name = raw.name ?? null;
      if (assetId !== null && (typeof assetId !== "string"
        || assetId.length < 1 || assetId.length > 128)) {
        return { ok: false, reason: `${at}.assetId must be a string of 1-128 characters` };
      }
      if (sha256 !== null && (typeof sha256 !== "string" || !SHA256_RE.test(sha256))) {
        return { ok: false, reason: `${at}.sha256 must be 64 lowercase hex characters` };
      }
      if (name !== null && (typeof name !== "string"
        || name.length < 1 || name.length > 256)) {
        return { ok: false, reason: `${at}.name must be a string of 1-256 characters` };
      }
      if (assetId === null && sha256 === null) {
        return { ok: false, reason: `${at} must give assetId and/or sha256` };
      }
      const ref: AssetRef = {
        assetId: assetId as string | null,
        sha256: sha256 as string | null,
        name: name as string | null,
      };
      const key = `${ref.assetId ?? ""}|${ref.sha256 ?? ""}`;
      if (!seen.has(key)) { seen.add(key); refs.push(ref); }
    }
  }
  if (refs.length > MAX_ASSET_REFS) {
    return { ok: false, reason: `assetRefs has over ${MAX_ASSET_REFS} entries` };
  }
  return { ok: true, refs };
}

/**
 * Resolve refs against candidate game_assets rows (rows matching any
 * ref id/sha, from any game, so foreign refs are detected as foreign
 * rather than unknown). Every ref must resolve to a row of `gameId`.
 */
export function resolveAssetRefs(
  refs: AssetRef[], rows: GameAssetRow[], gameId: string,
): { ok: true; resolved: ResolvedAssetRef[] }
  | { ok: false; reason: string } {
  const resolved: ResolvedAssetRef[] = [];
  for (const ref of refs) {
    const byId = ref.assetId
      ? rows.find((r) => r.id === ref.assetId) : undefined;
    const bySha = ref.sha256
      ? rows.filter((r) => r.sha256.toLowerCase() === ref.sha256)
      : [];
    const row = byId ?? bySha.find((r) => r.game_id === gameId) ?? bySha[0];
    const label = ref.assetId ?? ref.sha256 ?? "(empty)";
    if (!row) {
      return { ok: false,
        reason: `assetRef ${label} does not match any uploaded asset` };
    }
    if (row.game_id !== gameId) {
      return { ok: false,
        reason: `assetRef ${label} belongs to a different game` };
    }
    if (ref.sha256 && row.sha256.toLowerCase() !== ref.sha256) {
      return { ok: false,
        reason: `assetRef ${label} sha256 does not match the uploaded asset` };
    }
    if (ref.name && row.name !== ref.name) {
      return { ok: false,
        reason: `assetRef ${label} name does not match the uploaded asset` };
    }
    resolved.push({
      assetId: row.id,
      sha256: row.sha256.toLowerCase(),
      name: row.name,
      kind: row.kind,
      contentType: row.content_type,
      sizeBytes: row.size_bytes,
      downloadUrl: `/api/games/${gameId}/assets/${row.id}/download`,
    });
  }
  return { ok: true, resolved };
}

const ALLOWED_DOWNLOAD_CONTENT_TYPES = new Set(
  Object.values(ASSET_CONTENT_TYPES));

/**
 * Guards before serving stored bytes: row metadata must still describe
 * an allowed asset of this game (defense against tampered rows).
 */
export function validateAssetDownloadRow(
  row: GameAssetRow, gameId: string,
): string | null {
  if (row.game_id !== gameId) return "asset belongs to a different game";
  if (!SHA256_RE.test(row.sha256.toLowerCase())) return "asset sha256 is invalid";
  if (!Number.isInteger(row.size_bytes) || row.size_bytes < 1
    || row.size_bytes > MAX_ASSET_BYTES) {
    return "asset size is outside the supported range";
  }
  if (!ALLOWED_DOWNLOAD_CONTENT_TYPES.has(row.content_type)) {
    return "asset content type is not allowed";
  }
  if (!row.r2_key.startsWith(`assets/${encodeURIComponent(gameId)}/`)) {
    return "asset storage key is invalid";
  }
  return null;
}

/** Response headers for an asset download (hash + etag for verification). */
export function assetDownloadHeaders(
  row: GameAssetRow, opts: { publicRead: boolean },
): Record<string, string> {
  const filename = (row.name.split("/").pop() ?? "asset")
    .replace(/[^A-Za-z0-9._-]/g, "_");
  return {
    "content-type": row.content_type,
    "content-length": String(row.size_bytes),
    "content-disposition": `inline; filename="${filename}"`,
    "x-content-sha256": row.sha256.toLowerCase(),
    etag: `"${row.sha256.toLowerCase()}"`,
    // Content-addressed bytes never change: public assets may be cached
    // hard; owner-only (unpublished) assets must not be shared-cached.
    "cache-control": opts.publicRead
      ? "public, max-age=31536000, immutable"
      : "private, no-store",
  };
}
