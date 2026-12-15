/**
 * Backend auditor flow (migration 0020): pure validation/config/dispatch
 * helpers. Route wiring (auth, D1, notifications) lives in index.ts.
 *
 * A developer submits a source URL for their own game; the Worker stores
 * an audit_jobs row and, ONLY when both GITHUB_AUDITOR_TOKEN and
 * AUDITOR_CALLBACK_SECRET are configured, dispatches the
 * `audit-source.yml` workflow in mehedi42x/GameVerse-Auditor via the
 * GitHub workflow_dispatch API with inputs source_url / job_id /
 * callback_url. The auditor workflow later POSTs its report to
 * /api/audit/callback with header `x-auditor-secret`.
 *
 * Honest-disabled rule (same as push.ts / email-captcha.ts): with either
 * secret missing nothing is dispatched and the job is stored with status
 * `queued_disabled` — it is never reported as queued/running. A dispatch
 * is only reported ok when GitHub answered 2xx (204 expected); failures
 * land on the job as `dispatch_failed` with a sanitized reason. Secret
 * values are never returned, logged, or embedded in errors.
 *
 * Source URLs are restricted to https on an exact GitHub host allowlist
 * (no credentials, no non-default port), so the auditor can never be
 * pointed at an arbitrary/internal URL through this endpoint.
 */
import { constantTimeEqual } from "./security-hardening.ts";

export interface AuditorEnv {
  /** Worker secret: GitHub token able to dispatch workflows in
   *  mehedi42x/GameVerse-Auditor (`wrangler secret put
   *  GITHUB_AUDITOR_TOKEN`); never commit a value, never serve it. */
  GITHUB_AUDITOR_TOKEN?: string;
  /** Worker secret shared with the auditor workflow; it must send it
   *  back as the `x-auditor-secret` callback header. Never serve it. */
  AUDITOR_CALLBACK_SECRET?: string;
  /** Optional explicit callback URL handed to the workflow. When unset,
   *  the callback URL is the API request origin + /api/audit/callback. */
  AUDITOR_CALLBACK_URL?: string;
}

/** Injectable fetch (tests pass a fake; the Worker passes global fetch). */
export type AuditorFetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number }>;

export const AUDITOR_REPO = "mehedi42x/GameVerse-Auditor";
export const AUDITOR_WORKFLOW = "audit-source.yml";
export const AUDITOR_REF = "main";
export const AUDITOR_CALLBACK_PATH = "/api/audit/callback";

export const AUDIT_SOURCE_HOSTS = [
  "github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
] as const;

export const AUDIT_JOB_STATUSES = [
  "queued_disabled", "queued", "dispatched", "dispatch_failed",
  "running", "completed", "failed",
] as const;
export type AuditJobStatus = (typeof AUDIT_JOB_STATUSES)[number];

/** Terminal statuses a callback may report (aliases normalised below). */
export const AUDIT_CALLBACK_STATUSES = ["running", "completed", "failed"] as const;
export type AuditCallbackStatus = (typeof AUDIT_CALLBACK_STATUSES)[number];

export const MAX_AUDIT_SOURCE_URL = 2048;
export const MAX_AUDIT_SUMMARY = 2000;
export const MAX_AUDIT_REPORT_MARKDOWN = 100_000;
export const MAX_AUDIT_FINDINGS = 200;
export const MAX_AUDIT_TOOLS = 50;
export const MAX_AUDIT_FINDINGS_JSON_BYTES = 64 * 1024;
export const MAX_AUDIT_TOOLS_JSON_BYTES = 16 * 1024;
const MAX_AUDIT_ITEM_STRING = 2000;
const MAX_AUDIT_ITEM_DEPTH = 4;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmpty = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;

// ---------------------------------------------------------------------------
// Config resolution / status (never includes secret values)
// ---------------------------------------------------------------------------

export interface AuditorConfig {
  enabled: boolean;
  /** Why it is disabled (or "enabled"); safe to show the owner. */
  reason: string;
}

export function resolveAuditorConfig(env: AuditorEnv): AuditorConfig {
  if (!isNonEmpty(env.GITHUB_AUDITOR_TOKEN)) {
    return { enabled: false, reason: "GITHUB_AUDITOR_TOKEN secret is not set" };
  }
  if (!isNonEmpty(env.AUDITOR_CALLBACK_SECRET)) {
    return { enabled: false, reason: "AUDITOR_CALLBACK_SECRET secret is not set" };
  }
  return { enabled: true, reason: "enabled" };
}

/** Public status: boolean only, never secrets or config detail. */
export function auditorStatus(env: AuditorEnv) {
  return { enabled: resolveAuditorConfig(env).enabled };
}

/**
 * Callback URL handed to the workflow: AUDITOR_CALLBACK_URL when set
 * (must be https, or http on localhost for local dev), otherwise the
 * request origin + /api/audit/callback. A set-but-invalid override
 * returns null so dispatch fails honestly instead of silently sending
 * the report somewhere the owner did not configure.
 */
export function resolveAuditorCallbackUrl(
  env: AuditorEnv, requestOrigin: string,
): string | null {
  const override = env.AUDITOR_CALLBACK_URL?.trim();
  if (override) {
    let url: URL;
    try { url = new URL(override); } catch { return null; }
    const localHttp = url.protocol === "http:"
      && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
    if (url.protocol !== "https:" && !localHttp) return null;
    if (url.username || url.password) return null;
    url.hash = "";
    return url.toString();
  }
  let origin: URL;
  try { origin = new URL(requestOrigin); } catch { return null; }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") return null;
  return `${origin.origin}${AUDITOR_CALLBACK_PATH}`;
}

// ---------------------------------------------------------------------------
// Source URL validation
// ---------------------------------------------------------------------------

export function validateAuditSourceUrl(
  input: unknown,
): { ok: true; url: string } | { ok: false; reason: string } {
  if (typeof input !== "string" || input.trim().length === 0) {
    return { ok: false, reason: "sourceUrl is required" };
  }
  const raw = input.trim();
  if (raw.length > MAX_AUDIT_SOURCE_URL) {
    return { ok: false,
      reason: `sourceUrl must be at most ${MAX_AUDIT_SOURCE_URL} characters` };
  }
  let url: URL;
  try { url = new URL(raw); } catch {
    return { ok: false, reason: "sourceUrl must be a valid URL" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "sourceUrl must use https" };
  }
  if (!(AUDIT_SOURCE_HOSTS as readonly string[]).includes(url.hostname)) {
    return { ok: false,
      reason: `sourceUrl host must be one of ${AUDIT_SOURCE_HOSTS.join(", ")}` };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "sourceUrl must not contain credentials" };
  }
  if (url.port) {
    return { ok: false, reason: "sourceUrl must not specify a port" };
  }
  if (url.pathname.length < 2) {
    return { ok: false, reason: "sourceUrl must point at a repository or file" };
  }
  url.hash = ""; // fragments are client-side only; never forward them
  return { ok: true, url: url.toString() };
}

// ---------------------------------------------------------------------------
// GitHub workflow_dispatch
// ---------------------------------------------------------------------------

export interface AuditorDispatchInput {
  sourceUrl: string;
  jobId: string;
  callbackUrl: string;
}

/**
 * workflow_dispatch request for the auditor repo. Null while disabled,
 * so a caller can never accidentally dispatch without both secrets.
 * The token appears only in the Authorization header of this request.
 */
export function buildAuditorDispatchRequest(
  env: AuditorEnv, input: AuditorDispatchInput,
): { url: string; init: { method: string;
    headers: Record<string, string>; body: string } } | null {
  if (!resolveAuditorConfig(env).enabled) return null;
  return {
    url: `https://api.github.com/repos/${AUDITOR_REPO}`
      + `/actions/workflows/${AUDITOR_WORKFLOW}/dispatches`,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "GameVerse-API",
        authorization: `Bearer ${(env.GITHUB_AUDITOR_TOKEN as string).trim()}`,
      },
      body: JSON.stringify({
        ref: AUDITOR_REF,
        inputs: {
          source_url: input.sourceUrl,
          job_id: input.jobId,
          callback_url: input.callbackUrl,
        },
      }),
    },
  };
}

export type AuditorDispatchResult =
  | { ok: true; status: number }
  | { ok: false; disabled: true; reason: string }
  | { ok: false; disabled: false; reason: string; status?: number };

/**
 * Dispatch the auditor workflow. Disabled (the default): returns
 * { ok: false, disabled: true } WITHOUT any network call. Enabled: ok
 * only on a GitHub 2xx (204 expected); anything else is a failure the
 * caller records on the job — dispatch is never faked.
 */
export async function dispatchAuditJob(
  env: AuditorEnv,
  input: AuditorDispatchInput,
  fetchFn: AuditorFetchLike = fetch as unknown as AuditorFetchLike,
): Promise<AuditorDispatchResult> {
  const config = resolveAuditorConfig(env);
  if (!config.enabled) {
    return { ok: false, disabled: true,
      reason: `auditor is disabled (${config.reason})` };
  }
  const request = buildAuditorDispatchRequest(env, input);
  if (!request) {
    return { ok: false, disabled: true, reason: "auditor is disabled" };
  }
  try {
    const res = await fetchFn(request.url, request.init);
    if (res.ok && res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status };
    }
    return { ok: false, disabled: false, status: res.status,
      reason: `GitHub workflow dispatch answered ${res.status}` };
  } catch {
    return { ok: false, disabled: false,
      reason: "GitHub workflow dispatch request failed" };
  }
}

// ---------------------------------------------------------------------------
// Callback authentication + payload sanitising
// ---------------------------------------------------------------------------

/**
 * Authenticate a callback: 503 when AUDITOR_CALLBACK_SECRET is unset
 * (callback endpoint disabled), 401 on a missing/mismatched
 * `x-auditor-secret` header. Comparison is constant-time.
 */
export function verifyAuditorCallbackSecret(
  env: AuditorEnv, headerValue: string | null | undefined,
): { ok: true } | { ok: false; status: 503 | 401; reason: string } {
  const secret = env.AUDITOR_CALLBACK_SECRET;
  if (!isNonEmpty(secret)) {
    return { ok: false, status: 503,
      reason: "Auditor callback is not enabled (AUDITOR_CALLBACK_SECRET is not set)" };
  }
  if (typeof headerValue !== "string" || headerValue.length === 0
    || !constantTimeEqual(headerValue, secret)) {
    return { ok: false, status: 401, reason: "Invalid auditor secret" };
  }
  return { ok: true };
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/\b(password|passwd|secret|token|api[_-]?key|authorization|cookie|session)\b\s*[:=]\s*\S+/gi,
    "$1=[redacted]"],
  [/\bgv_session=[^;\s]+/gi, "gv_session=[redacted]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[redacted]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted]"],
];

/**
 * Sanitise free text from the auditor before storage: strip control
 * characters (keeping \n and \t for markdown), redact secret-looking
 * assignments/tokens, drop script/iframe/object/embed blocks (the
 * report is rendered as markdown by clients; raw active HTML must not
 * survive storage), and cap length.
 */
export function sanitizeAuditText(
  value: unknown, maxLength: number,
): string {
  let s = typeof value === "string" ? value : "";
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    s = s.replace(pattern, replacement);
  }
  s = s.replace(/<(script|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<\/?(script|iframe|object|embed)\b[^>]*>/gi, "");
  return s.slice(0, Math.max(0, maxLength));
}

/** Recursively sanitise one findings/tools item (bounded depth/strings). */
function sanitizeAuditItem(value: unknown, depth: number): unknown {
  if (typeof value === "string") {
    return sanitizeAuditText(value, MAX_AUDIT_ITEM_STRING);
  }
  if (typeof value === "number" || typeof value === "boolean"
    || value === null) {
    return value;
  }
  if (depth >= MAX_AUDIT_ITEM_DEPTH) return null;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => sanitizeAuditItem(v, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value).slice(0, 50)) {
      out[sanitizeAuditText(k, 100)] = sanitizeAuditItem(v, depth + 1);
    }
    return out;
  }
  return null;
}

/**
 * Sanitise + cap a findings/tools array. Items beyond the count cap,
 * and trailing items that would push the stored JSON over its byte
 * cap, are dropped (the report summary/markdown still carry the rest).
 */
export function sanitizeAuditItems(
  value: unknown[], maxItems: number, maxJsonBytes: number,
): { items: unknown[]; json: string } {
  const items: unknown[] = [];
  for (const raw of value.slice(0, maxItems)) {
    const item = sanitizeAuditItem(raw, 0);
    const candidate = [...items, item];
    if (new TextEncoder().encode(JSON.stringify(candidate)).length
      > maxJsonBytes) break;
    items.push(item);
  }
  return { items, json: JSON.stringify(items) };
}

const CALLBACK_STATUS_ALIASES: Record<string, AuditCallbackStatus> = {
  running: "running",
  in_progress: "running",
  completed: "completed",
  complete: "completed",
  succeeded: "completed",
  success: "completed",
  failed: "failed",
  failure: "failed",
  error: "failed",
};

export interface NormalizedAuditCallback {
  jobId: string;
  status: AuditCallbackStatus;
  summary: string;
  findings: unknown[];
  findingsJson: string;
  tools: unknown[];
  toolsJson: string;
  reportMarkdown: string;
}

/**
 * Validate + normalise a callback body
 * { jobId, status, summary?, findings?, tools?, reportMarkdown? }
 * (snake_case job_id / report_markdown accepted as aliases). Text is
 * capped and sanitised, never rejected merely for being long; wrong
 * types and unknown statuses are a 400-worthy error.
 */
export function normalizeAuditCallback(
  body: unknown,
): { ok: true; value: NormalizedAuditCallback }
  | { ok: false; reason: string } {
  if (!isRecord(body)) return { ok: false, reason: "body must be an object" };
  const jobId = body.jobId ?? body.job_id;
  if (typeof jobId !== "string" || jobId.length < 1 || jobId.length > 128) {
    return { ok: false, reason: "jobId is required" };
  }
  const statusRaw = typeof body.status === "string"
    ? body.status.trim().toLowerCase() : "";
  const status = CALLBACK_STATUS_ALIASES[statusRaw];
  if (!status) {
    return { ok: false,
      reason: `status must be one of ${AUDIT_CALLBACK_STATUSES.join(", ")}` };
  }
  if (body.summary !== undefined && body.summary !== null
    && typeof body.summary !== "string") {
    return { ok: false, reason: "summary must be a string" };
  }
  const reportMarkdown = body.reportMarkdown ?? body.report_markdown;
  if (reportMarkdown !== undefined && reportMarkdown !== null
    && typeof reportMarkdown !== "string") {
    return { ok: false, reason: "reportMarkdown must be a string" };
  }
  if (body.findings !== undefined && body.findings !== null
    && !Array.isArray(body.findings)) {
    return { ok: false, reason: "findings must be an array" };
  }
  if (body.tools !== undefined && body.tools !== null
    && !Array.isArray(body.tools)) {
    return { ok: false, reason: "tools must be an array" };
  }
  const findings = sanitizeAuditItems(
    (body.findings as unknown[] | null | undefined) ?? [],
    MAX_AUDIT_FINDINGS, MAX_AUDIT_FINDINGS_JSON_BYTES);
  const tools = sanitizeAuditItems(
    (body.tools as unknown[] | null | undefined) ?? [],
    MAX_AUDIT_TOOLS, MAX_AUDIT_TOOLS_JSON_BYTES);
  return {
    ok: true,
    value: {
      jobId,
      status,
      summary: sanitizeAuditText(body.summary ?? "", MAX_AUDIT_SUMMARY).trim(),
      findings: findings.items,
      findingsJson: findings.json,
      tools: tools.items,
      toolsJson: tools.json,
      reportMarkdown: sanitizeAuditText(
        reportMarkdown ?? "", MAX_AUDIT_REPORT_MARKDOWN),
    },
  };
}

// ---------------------------------------------------------------------------
// Rows -> API views
// ---------------------------------------------------------------------------

export interface AuditJobRow {
  id: string;
  game_id: string;
  developer_id: string;
  source_url: string;
  status: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  dispatched_at: string | null;
  completed_at: string | null;
}

export interface AuditReportRow {
  id: string;
  job_id: string;
  game_id: string;
  developer_id: string;
  status: string;
  summary: string;
  findings_json: string;
  tools_json: string;
  report_markdown: string;
  created_at: string;
  updated_at: string;
}

/** Job row joined with its (optional) report row, as the routes select. */
export interface AuditJobReportRow extends AuditJobRow {
  report_id: string | null;
  report_status: string | null;
  summary: string | null;
  findings_json: string | null;
  tools_json: string | null;
  report_markdown: string | null;
  report_created_at: string | null;
  report_updated_at: string | null;
}

export function publicAuditJob(r: AuditJobRow) {
  return {
    id: r.id,
    jobId: r.id,
    gameId: r.game_id,
    sourceUrl: r.source_url,
    status: r.status,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    dispatchedAt: r.dispatched_at,
    completedAt: r.completed_at,
  };
}

function parseJsonArray(json: string | null): unknown[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v : [];
  } catch {
    return []; // corrupt stored JSON degrades to empty, never fails reads
  }
}

/**
 * Job + report -> API view. The full reportMarkdown is included only
 * when `includeMarkdown` (single-job detail); list views carry
 * summary/findings/tools plus hasReport so a page of reports stays
 * small even at the markdown cap.
 */
export function publicAuditReport(
  r: AuditJobReportRow, opts: { includeMarkdown?: boolean } = {},
) {
  return {
    ...publicAuditJob(r),
    hasReport: r.report_id !== null,
    reportId: r.report_id,
    reportStatus: r.report_status,
    summary: r.summary ?? "",
    findings: parseJsonArray(r.findings_json),
    tools: parseJsonArray(r.tools_json),
    ...(opts.includeMarkdown
      ? { reportMarkdown: r.report_markdown ?? "" } : {}),
    reportCreatedAt: r.report_created_at,
    reportUpdatedAt: r.report_updated_at,
  };
}
