/**
 * GameVerse asset manager.
 *
 * Responsibilities:
 * - Classify package files into asset kinds and enforce per-kind size limits.
 * - Register assets with SHA-256 content hashing and dedupe identical bytes
 *   (the same texture under two paths is stored/downloaded once).
 * - Track which scenes/manifests reference which assets, and report
 *   references that point at assets which do not exist.
 * - Plan downloads for the Android client: given the assets a game version
 *   needs and the hashes already in the local cache, work out the minimal
 *   set still to fetch (this is what makes update downloads resumable and
 *   incremental — unchanged assets are never re-downloaded).
 * - LRU cache eviction under a size cap, with pinning for the currently
 *   installed/playing game.
 *
 * This package is pure logic + WebCrypto hashing; persistence (filesystem on
 * Android, R2 on the server) lives in the callers behind these interfaces.
 */
import { sha256Hex } from "../../game-package/src/index.ts";

export type AssetKind =
  | "model" | "texture" | "thumbnail" | "audio"
  | "scene" | "script" | "ui" | "data";

export const ASSET_KIND_LIMITS: Record<AssetKind, number> = {
  model: 25 * 1024 * 1024,
  texture: 10 * 1024 * 1024,
  thumbnail: 2 * 1024 * 1024,
  audio: 15 * 1024 * 1024,
  scene: 5 * 1024 * 1024,
  script: 32 * 1024, // matches the SDK script limit
  ui: 1 * 1024 * 1024,
  data: 5 * 1024 * 1024,
};

const EXTENSION_KINDS: Record<string, AssetKind> = {
  glb: "model", gltf: "model",
  png: "texture", jpg: "texture", jpeg: "texture", webp: "texture",
  mp3: "audio", ogg: "audio", wav: "audio",
  js: "script",
  txt: "data", md: "data",
};

/** Classify a package path. JSON is a scene/ui/data depending on location. */
export function detectAssetKind(path: string): AssetKind | null {
  const lower = path.toLowerCase();
  const base = lower.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1);
  if (["png", "jpg", "jpeg", "webp"].includes(ext) && base.startsWith("thumbnail")) {
    return "thumbnail";
  }
  if (ext === "json") {
    if (lower.startsWith("scenes/") || lower.includes("/scenes/")) return "scene";
    if (lower.startsWith("ui/") || lower.includes("/ui/")) return "ui";
    return "data";
  }
  return EXTENSION_KINDS[ext] ?? null;
}

export class AssetError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AssetError";
    this.code = code;
  }
}

export interface AssetRecord {
  /** Canonical (first-registered) path for this content. */
  path: string;
  /** Other paths whose bytes are identical to the canonical path. */
  aliases: string[];
  kind: AssetKind;
  size: number;
  sha256: string;
  /** Sources (scene paths, "manifest", ...) referencing this asset. */
  referencedBy: string[];
}

export interface AssetDescriptor {
  path: string;
  sha256: string;
  size: number;
  kind?: AssetKind;
}

/**
 * Registry of the assets in one game package (or one client's cache index).
 * Keyed internally by content hash so dedupe is structural, not a cleanup pass.
 */
export class AssetRegistry {
  private readonly byHash = new Map<string, AssetRecord>();
  private readonly hashByPath = new Map<string, string>();
  private readonly references = new Map<string, Set<string>>(); // source -> paths
  private readonly limits: Record<AssetKind, number>;

  constructor(limits?: Partial<Record<AssetKind, number>>) {
    this.limits = { ...ASSET_KIND_LIMITS, ...(limits ?? {}) };
  }

  private checkKindAndSize(path: string, size: number): AssetKind {
    const kind = detectAssetKind(path);
    if (!kind) {
      throw new AssetError("unknown-kind", `Cannot classify asset "${path}" by extension`);
    }
    if (!Number.isInteger(size) || size < 0) {
      throw new AssetError("bad-size", `Asset "${path}" has invalid size ${size}`);
    }
    if (size > this.limits[kind]) {
      throw new AssetError(
        "too-large",
        `Asset "${path}" (${kind}) is ${size} bytes; the ${kind} limit is ${this.limits[kind]}`,
      );
    }
    return kind;
  }

  private insert(path: string, size: number, sha256: string, kind: AssetKind): AssetRecord {
    const existingHash = this.hashByPath.get(path);
    if (existingHash !== undefined && existingHash !== sha256) {
      throw new AssetError(
        "path-conflict",
        `Asset path "${path}" is already registered with different content`,
      );
    }
    let record = this.byHash.get(sha256);
    if (!record) {
      record = { path, aliases: [], kind, size, sha256, referencedBy: [] };
      this.byHash.set(sha256, record);
    } else {
      if (record.size !== size) {
        throw new AssetError("hash-size-conflict", `Hash collision or corrupt metadata for "${path}"`);
      }
      if (record.path !== path && !record.aliases.includes(path)) {
        record.aliases.push(path);
        record.aliases.sort();
      }
    }
    this.hashByPath.set(path, sha256);
    return record;
  }

  /** Register raw bytes; hash is computed here. Returns the (deduped) record. */
  async register(path: string, bytes: Uint8Array): Promise<AssetRecord> {
    const kind = this.checkKindAndSize(path, bytes.length);
    return this.insert(path, bytes.length, await sha256Hex(bytes), kind);
  }

  /** Register known metadata (e.g. from a package manifest) without bytes. */
  registerMetadata(descriptor: AssetDescriptor): AssetRecord {
    const kind = descriptor.kind ?? this.checkKindAndSize(descriptor.path, descriptor.size);
    if (descriptor.kind) this.checkKindAndSize(descriptor.path, descriptor.size);
    if (!/^[0-9a-f]{64}$/.test(descriptor.sha256)) {
      throw new AssetError("bad-hash", `Asset "${descriptor.path}" sha256 must be 64 hex characters`);
    }
    return this.insert(descriptor.path, descriptor.size, descriptor.sha256, kind);
  }

  getByPath(path: string): AssetRecord | null {
    const hash = this.hashByPath.get(path);
    return hash ? this.byHash.get(hash) ?? null : null;
  }

  getByHash(sha256: string): AssetRecord | null {
    return this.byHash.get(sha256) ?? null;
  }

  /** All unique contents (deduped), sorted by canonical path. */
  assets(): AssetRecord[] {
    return [...this.byHash.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Every registered path, including aliases. */
  paths(): string[] {
    return [...this.hashByPath.keys()].sort();
  }

  /** Bytes actually stored/downloaded once dedupe is applied. */
  uniqueBytes(): number {
    return this.assets().reduce((n, a) => n + a.size, 0);
  }

  /** Bytes saved by dedupe versus storing every path separately. */
  dedupeSavedBytes(): number {
    let naive = 0;
    for (const hash of this.hashByPath.values()) {
      naive += this.byHash.get(hash)?.size ?? 0;
    }
    return naive - this.uniqueBytes();
  }

  // ---- References --------------------------------------------------------

  /** Record that `source` (a scene path, "manifest", ...) uses these paths. */
  addReferences(source: string, paths: Iterable<string>): void {
    let set = this.references.get(source);
    if (!set) {
      set = new Set();
      this.references.set(source, set);
    }
    for (const path of paths) {
      set.add(path);
      const record = this.getByPath(path);
      if (record && !record.referencedBy.includes(source)) {
        record.referencedBy.push(source);
        record.referencedBy.sort();
      }
    }
  }

  referenceCount(path: string): number {
    let n = 0;
    for (const set of this.references.values()) if (set.has(path)) n++;
    return n;
  }

  /** Referenced paths that were never registered — broken scene/manifest links. */
  missingReferences(): { source: string; path: string }[] {
    const missing: { source: string; path: string }[] = [];
    for (const [source, set] of this.references) {
      for (const path of set) {
        if (!this.hashByPath.has(path)) missing.push({ source, path });
      }
    }
    return missing.sort((a, b) =>
      a.source === b.source
        ? (a.path < b.path ? -1 : 1)
        : (a.source < b.source ? -1 : 1));
  }

  /** Registered assets nothing references (candidates for package warnings). */
  unreferencedAssets(): AssetRecord[] {
    return this.assets().filter(
      (a) => this.referenceCount(a.path) === 0 &&
        a.aliases.every((alias) => this.referenceCount(alias) === 0),
    );
  }
}

const REFERENCE_KEYS = new Set([
  "asset", "assets", "model", "texture", "sound", "audio", "image",
  "thumbnail", "src", "path", "file", "scene", "entryScene", "script",
]);

/**
 * Extract asset path references from a parsed scene/manifest JSON value.
 * Walks the whole structure; a string counts as a reference when it sits
 * under a known reference key OR looks like a package asset path
 * (known extension, no spaces, relative).
 */
export function extractAssetReferences(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (node: unknown, key: string | null): void => {
    if (typeof node === "string") {
      const looksLikePath =
        !node.includes(" ") && !node.startsWith("/") && !node.includes("..") &&
        detectAssetKind(node) !== null;
      if (looksLikePath && (key === null || REFERENCE_KEYS.has(key) || node.includes("/"))) {
        found.add(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, key);
      return;
    }
    if (typeof node === "object" && node !== null) {
      for (const [k, v] of Object.entries(node)) visit(v, k);
    }
  };
  visit(value, null);
  return [...found].sort();
}

// ---------------------------------------------------------------------------
// Download planning (incremental / resumable installs and updates)
// ---------------------------------------------------------------------------

export interface DownloadPlan {
  /** Unique contents still to fetch, largest first (progress-friendly). */
  toDownload: AssetDescriptor[];
  /** Required contents already in cache, by hash. */
  alreadyCached: AssetDescriptor[];
  bytesToDownload: number;
  bytesAlreadyCached: number;
  totalBytes: number;
}

/**
 * Given what a game version needs and the hashes a client already holds,
 * compute the minimal download set. Duplicate hashes in `required` collapse
 * to one download; the same plan function drives first install, update
 * (only changed assets) and resume (re-plan after an interrupted download —
 * whatever finished is in `cachedHashes`, the rest is still to fetch).
 */
export function planDownload(
  required: AssetDescriptor[],
  cachedHashes: Iterable<string>,
): DownloadPlan {
  const cached = new Set(cachedHashes);
  const unique = new Map<string, AssetDescriptor>();
  for (const asset of required) {
    if (!unique.has(asset.sha256)) unique.set(asset.sha256, asset);
  }
  const toDownload: AssetDescriptor[] = [];
  const alreadyCached: AssetDescriptor[] = [];
  for (const asset of unique.values()) {
    (cached.has(asset.sha256) ? alreadyCached : toDownload).push(asset);
  }
  toDownload.sort((a, b) => b.size - a.size || (a.path < b.path ? -1 : 1));
  alreadyCached.sort((a, b) => (a.path < b.path ? -1 : 1));
  const bytesToDownload = toDownload.reduce((n, a) => n + a.size, 0);
  const bytesAlreadyCached = alreadyCached.reduce((n, a) => n + a.size, 0);
  return {
    toDownload,
    alreadyCached,
    bytesToDownload,
    bytesAlreadyCached,
    totalBytes: bytesToDownload + bytesAlreadyCached,
  };
}

// ---------------------------------------------------------------------------
// LRU cache with size cap
// ---------------------------------------------------------------------------

interface CacheEntry { size: number; pinned: boolean; lastUsed: number }

/**
 * Client-side asset cache index (hash -> size/pin/recency). The bytes live on
 * disk; this decides what may be evicted. Pinned entries (the installed
 * game's current version) are never evicted, even if they alone exceed the
 * cap — eviction then reports the overflow instead of breaking the game.
 */
export class LruAssetCache {
  private readonly entries = new Map<string, CacheEntry>();
  private clock = 0;
  readonly capacityBytes: number;

  constructor(capacityBytes: number) {
    if (!Number.isInteger(capacityBytes) || capacityBytes <= 0) {
      throw new AssetError("bad-capacity", "Cache capacity must be a positive byte count");
    }
    this.capacityBytes = capacityBytes;
  }

  put(sha256: string, size: number, opts?: { pinned?: boolean }): void {
    const existing = this.entries.get(sha256);
    this.entries.set(sha256, {
      size,
      pinned: opts?.pinned ?? existing?.pinned ?? false,
      lastUsed: ++this.clock,
    });
  }

  /** Mark as used (returns false when absent). */
  touch(sha256: string): boolean {
    const entry = this.entries.get(sha256);
    if (!entry) return false;
    entry.lastUsed = ++this.clock;
    return true;
  }

  has(sha256: string): boolean {
    return this.entries.has(sha256);
  }

  hashes(): string[] {
    return [...this.entries.keys()];
  }

  pin(sha256: string): void {
    const entry = this.entries.get(sha256);
    if (entry) entry.pinned = true;
  }

  unpin(sha256: string): void {
    const entry = this.entries.get(sha256);
    if (entry) entry.pinned = false;
  }

  remove(sha256: string): boolean {
    return this.entries.delete(sha256);
  }

  totalBytes(): number {
    let n = 0;
    for (const entry of this.entries.values()) n += entry.size;
    return n;
  }

  /**
   * Evict least-recently-used unpinned entries until within capacity (or
   * until only pinned entries remain). Returns evicted hashes in eviction
   * order so the caller can delete the files.
   */
  evictToFit(): { evicted: string[]; bytesFreed: number; overflowBytes: number } {
    const evicted: string[] = [];
    let bytesFreed = 0;
    while (this.totalBytes() > this.capacityBytes) {
      let victim: string | null = null;
      let oldest = Infinity;
      for (const [hash, entry] of this.entries) {
        if (!entry.pinned && entry.lastUsed < oldest) {
          oldest = entry.lastUsed;
          victim = hash;
        }
      }
      if (victim === null) break; // only pinned entries left
      bytesFreed += this.entries.get(victim)!.size;
      this.entries.delete(victim);
      evicted.push(victim);
    }
    return {
      evicted,
      bytesFreed,
      overflowBytes: Math.max(0, this.totalBytes() - this.capacityBytes),
    };
  }
}
