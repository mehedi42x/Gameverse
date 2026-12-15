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
