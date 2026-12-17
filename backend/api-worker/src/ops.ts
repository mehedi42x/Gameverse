/**
 * Operations primitives: structured monitoring logs, crash-report
 * intake validation, and backup manifest/retention planning.
 *
 * Pure and dependency-free (no Cloudflare APIs) so every rule is
 * unit-tested. Honest scope: this module does NOT ship logs anywhere,
 * does NOT store crash reports, and does NOT take backups. It is the
 * validated/scrubbed boundary those systems must pass through:
 *  - monitoring: build redacted structured log lines + health summary
 *    (a log pipeline/alert sink still has to be configured);
 *  - crash: validate + scrub a client crash report (no tokens, no
 *    emails, bounded sizes) before any future storage;
 *  - backup: build a checksum manifest and a retention plan for
 *    D1/R2 exports (actually running/restoring a backup is an
 *    operator action with wrangler; see docs/OPS_MONITORING_BACKUP.md).
 * Nothing here may ever log or persist a secret: scrubbing is
 * deny-by-pattern and applied to every string that leaves this module.
 */

const SECRET_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._\-+/=]+/gi,
  /\b(?:token|secret|password|api[_-]?key|authorization|cookie)\s*[:=]\s*\S+/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, // email = PII
  /\b[A-Fa-f0-9]{32,}\b/g, // long hex (hashes/session ids)
];

/** Redact secrets/PII patterns and bound length. Never throws. */
export function scrubText(input: unknown, maxLen = 500): string {
  let s = typeof input === "string" ? input : String(input ?? "");
  for (const re of SECRET_PATTERNS) s = s.replace(re, "[redacted]");
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return s.length > maxLen ? s.slice(0, maxLen) + "…" : s;
}

export type LogLevel = "info" | "warn" | "error";
export interface LogEvent {
  level: LogLevel;
  event: string; // stable machine name, e.g. "room.join_rejected"
  at: string; // ISO timestamp
  fields: Record<string, string | number | boolean>;
}

/** Build one structured, scrubbed log event (JSON-serialisable). */
export function logEvent(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
  now = new Date(),
): LogEvent {
  const clean: LogEvent["fields"] = {};
  for (const [k, v] of Object.entries(fields).slice(0, 20)) {
    if (/token|secret|password|authorization|cookie|email/i.test(k)) continue;
    clean[scrubText(k, 64)] =
      typeof v === "number" || typeof v === "boolean" ? v : scrubText(v, 200);
  }
  return {
    level,
    event: scrubText(event, 80).replace(/\s+/g, "_") || "event",
    at: now.toISOString(),
    fields: clean,
  };
}

export interface HealthInput {
  dbOk: boolean;
  roomObjectsOk?: boolean;
  version: string;
  monetizationEnabled: boolean;
  uptimeSeconds?: number;
}
/** Health summary for /api/health-style reporting. No internals leak. */
export function healthSummary(h: HealthInput) {
  const ok = h.dbOk && h.roomObjectsOk !== false;
  return {
    ok,
    service: "gameverse-api",
    version: scrubText(h.version, 32),
    checks: { database: h.dbOk, rooms: h.roomObjectsOk ?? null },
    monetization: h.monetizationEnabled ? "enabled" : "disabled",
    ...(h.uptimeSeconds !== undefined
      ? { uptimeSeconds: Math.max(0, Math.floor(h.uptimeSeconds)) }
      : {}),
  };
}

// ------------------------------------------------------------------
// Crash reports (client -> server intake boundary)
// ------------------------------------------------------------------
export interface CrashReport {
  platform: "android" | "web" | "unknown";
  appVersion: string;
  buildStamp: string;
  message: string;
  stack: string; // scrubbed, bounded
  at: string;
}
export type CrashResult =
  | { ok: true; report: CrashReport }
  | { ok: false; reason: string };

/**
 * Validate + scrub an untrusted crash report. Rejects oversized or
 * malformed payloads; strips anything secret/PII-shaped. Storage,
 * deduplication and alerting are deliberately not done here.
 */
export function validateCrashReport(
  input: unknown,
  now = new Date(),
): CrashResult {
  if (typeof input !== "object" || input === null) {
    return { ok: false, reason: "bad_payload" };
  }
  const b = input as Record<string, unknown>;
  const message = scrubText(b.message, 500);
  if (!message) return { ok: false, reason: "empty_message" };
  const rawStack = typeof b.stack === "string" ? b.stack : "";
  if (rawStack.length > 20_000) return { ok: false, reason: "stack_too_large" };
  const platform =
    b.platform === "android" || b.platform === "web" ? b.platform : "unknown";
  return {
    ok: true,
    report: {
      platform,
      appVersion: scrubText(b.appVersion, 32) || "unknown",
      buildStamp: scrubText(b.buildStamp, 64) || "unknown",
      message,
      stack: scrubText(rawStack, 4000),
      at: now.toISOString(),
    },
  };
}

// ------------------------------------------------------------------
// Backup manifest + retention (planning only; operator runs exports)
// ------------------------------------------------------------------
export interface BackupEntry {
  name: string; // e.g. "d1/gameverse-2026-12-17.sql"
  bytes: number;
  sha256: string; // lowercase hex, 64 chars
  createdAt: string; // ISO
}
export interface BackupManifest {
  createdAt: string;
  entries: BackupEntry[];
  totalBytes: number;
}

export function buildBackupManifest(
  entries: BackupEntry[],
  now = new Date(),
): { ok: true; manifest: BackupManifest } | { ok: false; reason: string } {
  if (!entries.length) return { ok: false, reason: "empty" };
  for (const e of entries) {
    if (!e.name || e.name.includes("..") || e.name.startsWith("/")) {
      return { ok: false, reason: "bad_name" };
    }
    if (!Number.isFinite(e.bytes) || e.bytes < 0) {
      return { ok: false, reason: "bad_bytes" };
    }
    if (!/^[a-f0-9]{64}$/.test(e.sha256)) {
      return { ok: false, reason: "bad_sha256" };
    }
    if (Number.isNaN(Date.parse(e.createdAt))) {
      return { ok: false, reason: "bad_created_at" };
    }
  }
  return {
    ok: true,
    manifest: {
      createdAt: now.toISOString(),
      entries: [...entries].sort((a, b) => a.name.localeCompare(b.name)),
      totalBytes: entries.reduce((n, e) => n + e.bytes, 0),
    },
  };
}

/**
 * Retention plan: keep the newest `keepDaily` daily backups plus the
 * newest backup of each of the last `keepWeekly` ISO weeks; everything
 * else is listed for deletion. Pure planning — deletes nothing.
 */
export function retentionPlan(
  backups: { name: string; createdAt: string }[],
  keepDaily = 7,
  keepWeekly = 4,
): { keep: string[]; delete: string[] } {
  const sorted = [...backups]
    .filter((b) => !Number.isNaN(Date.parse(b.createdAt)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const keep = new Set<string>();
  for (const b of sorted.slice(0, Math.max(0, keepDaily))) keep.add(b.name);
  const weeksSeen = new Set<string>();
  for (const b of sorted) {
    const d = new Date(b.createdAt);
    // ISO week key (UTC, Monday-based approximation via year+week no).
    const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
    const week = Math.floor((d.getTime() - jan1) / (7 * 86_400_000));
    const key = `${d.getUTCFullYear()}-w${week}`;
    if (!weeksSeen.has(key) && weeksSeen.size < keepWeekly) {
      weeksSeen.add(key);
      keep.add(b.name);
    }
  }
  // Never plan to delete the single newest backup.
  if (sorted.length) keep.add(sorted[0].name);
  return {
    keep: sorted.filter((b) => keep.has(b.name)).map((b) => b.name),
    delete: sorted.filter((b) => !keep.has(b.name)).map((b) => b.name),
  };
}
