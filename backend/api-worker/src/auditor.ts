/**
 * Backend auditor flow (migration 0020): pure validation/config/dispatch
 * helpers. Route wiring (auth, D1, notifications) lives in index.ts.
 *
 * A developer submits a GitHub source URL or a base64 source archive
 * (migration 0021: private R2 PACKAGES + expiring HMAC download URL
 * handed to the workflow, never a public/signed R2 URL) for their own
 * game; the Worker stores
 * an audit_jobs row and, ONLY when both GITHUB_AUDITOR_TOKEN and
 * AUDITOR_CALLBACK_SECRET are configured, dispatches the
 * `audit-source.yml` workflow in mehedi42x/GameVerse-Auditor via the
 * GitHub workflow_dispatch API with inputs source_url / job_id /
 * callback_url. The auditor workflow later POSTs its report to
 * /api/audit/callback, authenticated by HMAC signature
 * (`x-auditor-signature: sha256=HMAC(timestamp.rawBody)` +
 * `x-auditor-timestamp`, 5-minute window) when a signature header is
 * present, or by the legacy `x-auditor-secret` header for compat; the
 * auth method is recorded per callback and replays/idempotency keys
 * are claimed in D1 (migration 0021).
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
import { constantTimeEqual, sha256HexBytes } from "./security-hardening.ts";

export interface AuditorEnv {
  /** GitHub App auth (preferred): app id + installation id are config
   *  (vars), the RSA private key is a Worker SECRET. All three set =>
   *  RS256 JWT -> installation access token (cached in-isolate).
   *  Any-but-not-all set => disabled, no silent token fallback. */
  GITHUB_AUDITOR_APP_ID?: string;
  GITHUB_AUDITOR_INSTALLATION_ID?: string;
  /** PEM (PKCS#1 "RSA PRIVATE KEY" as GitHub issues, or PKCS#8);
   *  literal \n escapes are accepted. Never commit/serve/log it. */
  GITHUB_AUDITOR_APP_PRIVATE_KEY?: string;
  /** Legacy fallback: GitHub token able to dispatch workflows in
   *  mehedi42x/GameVerse-Auditor (`wrangler secret put
   *  GITHUB_AUDITOR_TOKEN`); never commit a value, never serve it. */
  GITHUB_AUDITOR_TOKEN?: string;
  /** Optional overrides (vars): owner/repo, workflow file, ref. */
  GITHUB_AUDITOR_REPO?: string;
  GITHUB_AUDITOR_WORKFLOW?: string;
  GITHUB_AUDITOR_REF?: string;
  /** Audit policy version sent as workflow input (default "1"). */
  AUDITOR_POLICY_VERSION?: string;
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
) => Promise<{ ok: boolean; status: number;
  json?: () => Promise<unknown> }>;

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

/** Every env var the auditor reads (names only; see wrangler.toml and
 *  scripts/test-auditor-connection.mjs). Secrets via `wrangler secret
 *  put`, never committed: GITHUB_AUDITOR_APP_PRIVATE_KEY,
 *  GITHUB_AUDITOR_TOKEN, AUDITOR_CALLBACK_SECRET. */
export const AUDITOR_ENV_VARS = [
  "GITHUB_AUDITOR_APP_ID", "GITHUB_AUDITOR_INSTALLATION_ID",
  "GITHUB_AUDITOR_APP_PRIVATE_KEY", "GITHUB_AUDITOR_TOKEN",
  "GITHUB_AUDITOR_REPO", "GITHUB_AUDITOR_WORKFLOW", "GITHUB_AUDITOR_REF",
  "AUDITOR_CALLBACK_SECRET", "AUDITOR_CALLBACK_URL",
  "AUDITOR_POLICY_VERSION",
] as const;

/** Detailed lifecycle statuses. audit_jobs.status keeps the coarse
 *  0020 set (DB CHECK); the detailed value is stored in
 *  audit_jobs.status_detail (0021) and accepted on callbacks. */
export const AUDITOR_DETAILED_STATUSES = [
  "queued_disabled", "queued", "dispatching", "dispatched",
  "dispatch_failed", "downloading", "extracting", "scanning",
  "building", "reporting", "running", "completed", "failed",
  "cancelled", "timed_out", "incomplete",
] as const;
export type AuditorDetailedStatus =
  (typeof AUDITOR_DETAILED_STATUSES)[number];

/** Dispatch failure categories recorded on the job. */
export const AUDITOR_DISPATCH_ERROR_CATEGORIES = [
  "disabled", "config", "auth", "permission", "not_found",
  "validation", "rate_limited", "github_server", "network", "unknown",
] as const;
export type AuditorDispatchErrorCategory =
  (typeof AUDITOR_DISPATCH_ERROR_CATEGORIES)[number];

export const DEFAULT_AUDITOR_POLICY_VERSION = "1";
export function resolveAuditorPolicyVersion(env: AuditorEnv): string {
  const v = env.AUDITOR_POLICY_VERSION?.trim();
  return v && /^[A-Za-z0-9._-]{1,64}$/.test(v)
    ? v : DEFAULT_AUDITOR_POLICY_VERSION;
}
export function resolveAuditorRepo(env: AuditorEnv): string {
  const v = env.GITHUB_AUDITOR_REPO?.trim();
  return v && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v)
    ? v : AUDITOR_REPO;
}

export const MAX_AUDIT_SOURCE_URL = 2048;
export const MAX_AUDIT_SUMMARY = 2000;
export const MAX_AUDIT_REPORT_MARKDOWN = 100_000;
export const MAX_AUDIT_FINDINGS = 200;
export const MAX_AUDIT_TOOLS = 50;
export const MAX_AUDIT_FINDINGS_JSON_BYTES = 64 * 1024;
export const MAX_AUDIT_TOOLS_JSON_BYTES = 16 * 1024;
const MAX_AUDIT_ITEM_STRING = 2000;
const MAX_AUDIT_ITEM_DEPTH = 4;
/** Decoded archive cap for {archiveBase64} submits (10 MiB). */
export const MAX_AUDIT_ARCHIVE_BYTES = 10 * 1024 * 1024;
/** JSON body cap for audit/submit: base64 inflates by 4/3, plus slack
 *  for archiveName/fields. index.ts applies this instead of the global
 *  3MB cap on that route only; the decoded cap above is still enforced
 *  before allocation. (A chunked body without Content-Length bypasses
 *  the header check, as elsewhere; the decoded cap still bounds it.) */
export const MAX_AUDIT_SUBMIT_BODY_BYTES =
  Math.ceil(MAX_AUDIT_ARCHIVE_BYTES * 4 / 3) + 64 * 1024;
export const MAX_AUDIT_ARTIFACTS = 50;
/** HMAC callback timestamp window (replay protection). */
export const AUDITOR_CALLBACK_WINDOW_MS = 5 * 60 * 1000;
/** Archive download token lifetime handed to the auditor workflow. */
export const AUDIT_SOURCE_DOWNLOAD_TTL_SECONDS = 6 * 60 * 60;
export const AUDIT_SOURCE_DOWNLOAD_PATH = "/api/audit/source";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmpty = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;

// ---------------------------------------------------------------------------
// Config resolution / status (never includes secret values)
// ---------------------------------------------------------------------------

export type AuditorAuthMethod = "github_app" | "token";

export interface AuditorConfig {
  enabled: boolean;
  /** Why it is disabled (or "enabled"); safe to show the owner. */
  reason: string;
  authMethod: AuditorAuthMethod | null;
}

export function resolveAuditorConfig(env: AuditorEnv): AuditorConfig {
  const appVars: [string, string | undefined][] = [
    ["GITHUB_AUDITOR_APP_ID", env.GITHUB_AUDITOR_APP_ID],
    ["GITHUB_AUDITOR_INSTALLATION_ID", env.GITHUB_AUDITOR_INSTALLATION_ID],
    ["GITHUB_AUDITOR_APP_PRIVATE_KEY", env.GITHUB_AUDITOR_APP_PRIVATE_KEY],
  ];
  const appSet = appVars.filter(([, v]) => isNonEmpty(v));
  let authMethod: AuditorAuthMethod | null = null;
  if (appSet.length === appVars.length) {
    if (!/^\d+$/.test((env.GITHUB_AUDITOR_APP_ID as string).trim())
      || !/^\d+$/.test(
        (env.GITHUB_AUDITOR_INSTALLATION_ID as string).trim())) {
      return { enabled: false, authMethod: null,
        reason: "GITHUB_AUDITOR_APP_ID and"
          + " GITHUB_AUDITOR_INSTALLATION_ID must be numeric" };
    }
    authMethod = "github_app";
  } else if (appSet.length > 0) {
    const missing = appVars.filter(([, v]) => !isNonEmpty(v))
      .map(([name]) => name).join(", ");
    return { enabled: false, authMethod: null,
      reason: `GitHub App auth is partially configured (missing ${missing})` };
  } else if (isNonEmpty(env.GITHUB_AUDITOR_TOKEN)) {
    authMethod = "token";
  } else {
    return { enabled: false, authMethod: null,
      reason: "neither GitHub App auth (GITHUB_AUDITOR_APP_ID +"
        + " GITHUB_AUDITOR_INSTALLATION_ID +"
        + " GITHUB_AUDITOR_APP_PRIVATE_KEY) nor GITHUB_AUDITOR_TOKEN"
        + " secret is set" };
  }
  if (!isNonEmpty(env.AUDITOR_CALLBACK_SECRET)) {
    return { enabled: false, authMethod,
      reason: "AUDITOR_CALLBACK_SECRET secret is not set" };
  }
  return { enabled: true, reason: "enabled", authMethod };
}

/** Public status: enabled + auth method only, never secret values. */
export function auditorStatus(env: AuditorEnv) {
  const config = resolveAuditorConfig(env);
  return { enabled: config.enabled, authMethod: config.authMethod };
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
  /** Defaults to jobId when the submission id was not stored. */
  submissionId?: string;
  /** Private R2 key for archive submits; "" for URL submits. Sent
   *  only as a workflow input, never in API responses. */
  sourceObjectKey?: string;
  sourceSha256?: string;
  policyVersion?: string;
}

/**
 * workflow_dispatch request for the auditor repo. Null while disabled,
 * so a caller can never accidentally dispatch without both secrets.
 * The token appears only in the Authorization header of this request.
 */
export function buildAuditorDispatchRequest(
  env: AuditorEnv, input: AuditorDispatchInput, accessToken?: string,
): { url: string; init: { method: string;
    headers: Record<string, string>; body: string } } | null {
  const config = resolveAuditorConfig(env);
  if (!config.enabled) return null;
  // GitHub App mode needs an exchanged installation token; legacy mode
  // uses the configured token directly.
  const token = config.authMethod === "github_app"
    ? accessToken?.trim()
    : (env.GITHUB_AUDITOR_TOKEN as string).trim();
  if (!token) return null;
  const workflow = env.GITHUB_AUDITOR_WORKFLOW?.trim()
    && /^[A-Za-z0-9_.-]+\.ya?ml$/.test(env.GITHUB_AUDITOR_WORKFLOW.trim())
    ? env.GITHUB_AUDITOR_WORKFLOW.trim() : AUDITOR_WORKFLOW;
  const ref = env.GITHUB_AUDITOR_REF?.trim()
    && /^[A-Za-z0-9._\/-]{1,128}$/.test(env.GITHUB_AUDITOR_REF.trim())
    ? env.GITHUB_AUDITOR_REF.trim() : AUDITOR_REF;
  return {
    url: `https://api.github.com/repos/${resolveAuditorRepo(env)}`
      + `/actions/workflows/${workflow}/dispatches`,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "GameVerse-API",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ref,
        inputs: {
          source_url: input.sourceUrl,
          job_id: input.jobId,
          submission_id: input.submissionId ?? input.jobId,
          audit_job_id: input.jobId,
          source_object_key: input.sourceObjectKey ?? "",
          source_sha256: input.sourceSha256 ?? "",
          policy_version: input.policyVersion
            ?? resolveAuditorPolicyVersion(env),
          callback_url: input.callbackUrl,
        },
      }),
    },
  };
}

export type AuditorDispatchResult =
  | { ok: true; status: number; attempts: number;
      authMethod: AuditorAuthMethod }
  | { ok: false; disabled: boolean; reason: string; status?: number;
      category: AuditorDispatchErrorCategory; retryable: boolean;
      attempts: number; authMethod: AuditorAuthMethod | null };

/** Classify a GitHub dispatch/token-exchange failure. Retryable:
 *  rate_limited, github_server, network (and one auth refresh in
 *  GitHub App mode, handled by dispatchAuditJob). */
export function classifyAuditorDispatchError(
  status: number | null,
): { category: AuditorDispatchErrorCategory; retryable: boolean } {
  if (status === null) return { category: "network", retryable: true };
  if (status === 401) return { category: "auth", retryable: false };
  if (status === 403) return { category: "permission", retryable: false };
  if (status === 404) return { category: "not_found", retryable: false };
  if (status === 422) return { category: "validation", retryable: false };
  if (status === 429) return { category: "rate_limited", retryable: true };
  if (status >= 500) return { category: "github_server", retryable: true };
  return { category: "unknown", retryable: false };
}

export interface AuditorDispatchOptions {
  maxAttempts?: number;
  /** Injectable for tests; default real timer backoff. */
  sleep?: (ms: number) => Promise<void>;
  nowMs?: number;
}

/**
 * Dispatch the auditor workflow. Disabled (the default): returns
 * { ok: false, disabled: true } WITHOUT any network call. GitHub App
 * mode first exchanges a cached installation token. Retryable
 * failures (429/5xx/network) retry up to maxAttempts (default 3)
 * with backoff; a 401 in App mode clears the token cache and retries
 * once with a fresh token. Ok only on a GitHub 2xx (204 expected) —
 * dispatch is never faked, and token/key values never appear in
 * reasons.
 */
export async function dispatchAuditJob(
  env: AuditorEnv,
  input: AuditorDispatchInput,
  fetchFn: AuditorFetchLike = fetch as unknown as AuditorFetchLike,
  opts: AuditorDispatchOptions = {},
): Promise<AuditorDispatchResult> {
  const config = resolveAuditorConfig(env);
  if (!config.enabled || !config.authMethod) {
    return { ok: false, disabled: true, attempts: 0,
      category: "disabled", retryable: false, authMethod: null,
      reason: `auditor is disabled (${config.reason})` };
  }
  const maxAttempts = Math.min(5, Math.max(1, opts.maxAttempts ?? 3));
  const sleep = opts.sleep
    ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let accessToken: string | undefined;
  let authRefreshed = false;
  let last: AuditorDispatchResult | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (config.authMethod === "github_app" && !accessToken) {
      const exchanged = await getAuditorInstallationToken(
        env, fetchFn, opts.nowMs);
      if (!exchanged.ok) {
        const { category, retryable } =
          classifyAuditorDispatchError(exchanged.status ?? null);
        last = { ok: false, disabled: false, attempts: attempt,
          status: exchanged.status, category, retryable,
          authMethod: config.authMethod, reason: exchanged.reason };
        if (!retryable || attempt === maxAttempts) return last;
        await sleep(250 * attempt);
        continue;
      }
      accessToken = exchanged.token;
    }
    const request = buildAuditorDispatchRequest(env, input, accessToken);
    if (!request) {
      return { ok: false, disabled: true, attempts: attempt,
        category: "config", retryable: false,
        authMethod: config.authMethod,
        reason: "auditor dispatch is not configured" };
    }
    let status: number | null = null;
    try {
      const res = await fetchFn(request.url, request.init);
      status = res.status;
      if (res.ok && res.status >= 200 && res.status < 300) {
        return { ok: true, status: res.status, attempts: attempt,
          authMethod: config.authMethod };
      }
    } catch {
      status = null;
    }
    // Expired/revoked cached installation token: refresh once.
    if (status === 401 && config.authMethod === "github_app"
      && !authRefreshed && attempt < maxAttempts) {
      authRefreshed = true;
      accessToken = undefined;
      clearAuditorInstallationTokenCache(env);
      continue;
    }
    const { category, retryable } = classifyAuditorDispatchError(status);
    last = { ok: false, disabled: false, attempts: attempt,
      ...(status !== null ? { status } : {}), category, retryable,
      authMethod: config.authMethod,
      reason: status !== null
        ? `GitHub workflow dispatch answered ${status} (${category})`
        : "GitHub workflow dispatch request failed (network)" };
    if (!retryable || attempt === maxAttempts) return last;
    await sleep(250 * attempt);
  }
  return last as AuditorDispatchResult;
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
  downloading: "running",
  extracting: "running",
  scanning: "running",
  building: "running",
  reporting: "running",
  completed: "completed",
  complete: "completed",
  succeeded: "completed",
  success: "completed",
  incomplete: "completed", // verdict carries INCOMPLETE; job is done
  failed: "failed",
  failure: "failed",
  error: "failed",
  cancelled: "failed",
  canceled: "failed",
  timed_out: "failed",
  timeout: "failed",
};

export interface NormalizedAuditCallback {
  jobId: string;
  status: AuditCallbackStatus;
  /** Detailed status as reported (AUDITOR_DETAILED_STATUSES). */
  statusDetail: string;
  summary: string;
  findings: unknown[];
  findingsJson: string;
  tools: unknown[];
  toolsJson: string;
  artifacts: unknown[];
  artifactsJson: string;
  /** PASS|FAIL|INCOMPLETE when the auditor sent one, else null. */
  verdict: string | null;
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
  if (body.artifacts !== undefined && body.artifacts !== null
    && !Array.isArray(body.artifacts)) {
    return { ok: false, reason: "artifacts must be an array" };
  }
  if (body.verdict !== undefined && body.verdict !== null
    && typeof body.verdict !== "string") {
    return { ok: false, reason: "verdict must be a string" };
  }
  const findings = sanitizeAuditItems(
    (body.findings as unknown[] | null | undefined) ?? [],
    MAX_AUDIT_FINDINGS, MAX_AUDIT_FINDINGS_JSON_BYTES);
  const tools = sanitizeAuditItems(
    (body.tools as unknown[] | null | undefined) ?? [],
    MAX_AUDIT_TOOLS, MAX_AUDIT_TOOLS_JSON_BYTES);
  const artifacts = sanitizeAuditItems(
    (body.artifacts as unknown[] | null | undefined) ?? [],
    MAX_AUDIT_ARTIFACTS, MAX_AUDIT_TOOLS_JSON_BYTES);
  const verdictRaw = typeof body.verdict === "string"
    ? body.verdict.trim().toUpperCase() : "";
  let verdict = ["PASS", "FAIL", "INCOMPLETE"].includes(verdictRaw)
    ? verdictRaw : null;
  // The verdict now opens the publish gate, so never trust it blindly:
  // recompute the ceiling from the same payload. Critical/high findings
  // force FAIL, skipped/failed tools force at most INCOMPLETE, and a
  // non-terminal callback carries no verdict at all. A missing verdict
  // stays null (not a pass).
  if (status === "running") verdict = null;
  else if (verdict === "PASS") {
    const sev = (f: unknown) => isRecord(f)
      ? String(f.severity ?? "").trim().toLowerCase() : "";
    const toolStatus = (t: unknown) => isRecord(t)
      ? String(t.status ?? "").trim().toLowerCase() : "";
    if (findings.items.some((f) => ["critical", "high"].includes(sev(f)))) {
      verdict = "FAIL";
    } else if (tools.items.length === 0 || tools.items.some((t) =>
      ["skipped", "failed", "failure", "error"].includes(toolStatus(t)))) {
      verdict = "INCOMPLETE";
    }
  }
  return {
    ok: true,
    value: {
      jobId,
      status,
      statusDetail: (AUDITOR_DETAILED_STATUSES as readonly string[])
        .includes(statusRaw) ? statusRaw : status,
      summary: sanitizeAuditText(body.summary ?? "", MAX_AUDIT_SUMMARY).trim(),
      findings: findings.items,
      findingsJson: findings.json,
      tools: tools.items,
      toolsJson: tools.json,
      artifacts: artifacts.items,
      artifactsJson: artifacts.json,
      verdict,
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
  /** Migration 0021 columns; absent/null on pre-0021 rows. */
  source_kind?: string | null;
  source_sha256?: string | null;
  source_r2_key?: string | null;
  source_name?: string | null;
  source_format?: string | null;
  source_size_bytes?: number | null;
  submission_id?: string | null;
  status_detail?: string | null;
  policy_version?: string | null;
  dispatch_attempts?: number | null;
  dispatch_error_category?: string | null;
  /** Migration 0022: version this audit was submitted for (publish gate). */
  version_id?: string | null;
  version_content_hash?: string | null;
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
  /** Migration 0022; absent/null pre-migration or when not reported. */
  verdict?: string | null;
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
  verdict?: string | null;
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
    sourceKind: r.source_kind ?? "url",
    sourceSha256: r.source_sha256 ?? null,
    sourceName: r.source_name ?? null,
    sourceFormat: r.source_format ?? null,
    sourceSizeBytes: r.source_size_bytes ?? null,
    hasArchive: Boolean(r.source_r2_key),
    submissionId: r.submission_id ?? r.id,
    statusDetail: r.status_detail ?? r.status,
    policyVersion: r.policy_version ?? null,
    dispatchAttempts: r.dispatch_attempts ?? 0,
    dispatchErrorCategory: r.dispatch_error_category ?? null,
    versionId: r.version_id ?? null,
    versionContentHash: r.version_content_hash ?? null,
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
    verdict: r.verdict ?? null,
    summary: r.summary ?? "",
    findings: parseJsonArray(r.findings_json),
    tools: parseJsonArray(r.tools_json),
    ...(opts.includeMarkdown
      ? { reportMarkdown: r.report_markdown ?? "" } : {}),
    reportCreatedAt: r.report_created_at,
    reportUpdatedAt: r.report_updated_at,
  };
}

// ---------------------------------------------------------------------------
// Archive submit (migration 0021): base64 zip/tar -> private R2 PACKAGES.
// There is no signed-R2-URL infra, so the workflow is handed a backend
// download URL carrying a short-lived HMAC token (below); the R2 key
// itself is never exposed in API views or dispatch inputs.
// ---------------------------------------------------------------------------

export type AuditArchiveFormat =
  "zip" | "tar" | "tar.gz" | "tar.bz2" | "tar.xz";

export const AUDIT_ARCHIVE_CONTENT_TYPES: Record<AuditArchiveFormat, string> = {
  zip: "application/zip",
  tar: "application/x-tar",
  "tar.gz": "application/gzip",
  "tar.bz2": "application/x-bzip2",
  "tar.xz": "application/x-xz",
};

const ARCHIVE_EXT_FORMAT: [string, AuditArchiveFormat][] = [
  [".tar.gz", "tar.gz"], [".tgz", "tar.gz"],
  [".tar.bz2", "tar.bz2"], [".tbz2", "tar.bz2"],
  [".tar.xz", "tar.xz"], [".txz", "tar.xz"],
  [".zip", "zip"], [".tar", "tar"],
];

/** Sniff archive format from magic bytes; null when unrecognised.
 *  zip: PK\x03\x04 (entry), PK\x05\x06 (empty), PK\x07\x08 (spanned);
 *  gzip 1f 8b; bzip2 "BZh"; xz fd 37 7a 58 5a 00; tar "ustar" @257. */
export function sniffAuditArchiveFormat(
  bytes: Uint8Array,
): AuditArchiveFormat | null {
  const at = (off: number, ...vals: number[]) =>
    vals.every((v, i) => bytes[off + i] === v);
  if (bytes.length >= 4 && at(0, 0x50, 0x4b)
    && (at(2, 0x03, 0x04) || at(2, 0x05, 0x06) || at(2, 0x07, 0x08))) {
    return "zip";
  }
  if (bytes.length >= 2 && at(0, 0x1f, 0x8b)) return "tar.gz";
  if (bytes.length >= 3 && at(0, 0x42, 0x5a, 0x68)) return "tar.bz2";
  if (bytes.length >= 6 && at(0, 0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00)) {
    return "tar.xz";
  }
  if (bytes.length >= 262
    && new TextDecoder().decode(bytes.subarray(257, 262)) === "ustar") {
    return "tar";
  }
  return null;
}

/** Basename-only, traversal-proof archive name (<=128 chars). */
export function sanitizeAuditArchiveName(
  name: unknown, format: AuditArchiveFormat,
): string {
  const raw = typeof name === "string" ? name : "";
  const base = raw.split(/[\\/]/).pop() ?? "";
  const safe = base.replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+/, "").slice(0, 128);
  return safe || `source.${format}`;
}

const AUDIT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type AuditArchiveDecode =
  | { ok: true; bytes: Uint8Array; name: string;
      format: AuditArchiveFormat; contentType: string }
  | { ok: false; status: 400 | 413; reason: string };

/**
 * Decode + validate {archiveBase64, archiveName}: strict base64,
 * decoded cap checked BEFORE decoding, magic bytes must be a known
 * archive format and agree with the name's extension when it has a
 * recognised one (a .zip name over gzip bytes is rejected).
 */
export function decodeAuditArchive(
  archiveBase64: unknown, archiveName?: unknown,
  maxBytes = MAX_AUDIT_ARCHIVE_BYTES,
): AuditArchiveDecode {
  if (typeof archiveBase64 !== "string" || archiveBase64.length === 0) {
    return { ok: false, status: 400, reason: "archiveBase64 is required" };
  }
  if (archiveName !== undefined && archiveName !== null
    && (typeof archiveName !== "string" || archiveName.length > 256)) {
    return { ok: false, status: 400,
      reason: "archiveName must be a string of at most 256 characters" };
  }
  const compact = archiveBase64.replace(/\s+/g, "");
  if (!AUDIT_BASE64_RE.test(compact) || compact.length % 4 !== 0) {
    return { ok: false, status: 400,
      reason: "archiveBase64 is not valid base64" };
  }
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  const decodedBytes = (compact.length / 4) * 3 - padding;
  if (decodedBytes > maxBytes) {
    return { ok: false, status: 413,
      reason: `archive is over the ${maxBytes}-byte decoded limit` };
  }
  let bytes: Uint8Array;
  try {
    const bin = atob(compact);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    return { ok: false, status: 400,
      reason: "archiveBase64 is not valid base64" };
  }
  if (bytes.length === 0) {
    return { ok: false, status: 400, reason: "archive is empty" };
  }
  const format = sniffAuditArchiveFormat(bytes);
  if (!format) {
    return { ok: false, status: 400,
      reason: "archive must be zip or tar (.tar/.tar.gz/.tar.bz2/.tar.xz)"
        + " — magic bytes did not match" };
  }
  const name = sanitizeAuditArchiveName(archiveName, format);
  const lower = name.toLowerCase();
  const declared = ARCHIVE_EXT_FORMAT.find(([ext]) => lower.endsWith(ext));
  if (declared && declared[1] !== format) {
    return { ok: false, status: 400,
      reason: `archiveName extension implies ${declared[1]} but the`
        + ` bytes are ${format}` };
  }
  return { ok: true, bytes, name, format,
    contentType: AUDIT_ARCHIVE_CONTENT_TYPES[format] };
}

export async function auditArchiveSha256(
  bytes: Uint8Array,
): Promise<string> {
  return sha256HexBytes(bytes);
}

/** Private R2 key: audit-source/<gameId>/<jobId>/<sha256>-<name>. */
export function auditSourceR2Key(
  gameId: string, jobId: string, sha256: string, name: string,
): string {
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "_");
  return `audit-source/${encodeURIComponent(gameId)}`
    + `/${encodeURIComponent(jobId)}/${sha256}-${safe}`;
}

// ---------------------------------------------------------------------------
// HMAC primitives: callback signature + archive download token.
// Both keyed by AUDITOR_CALLBACK_SECRET (the only auditor secret).
// ---------------------------------------------------------------------------

export async function hmacSha256Hex(
  secret: string, message: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)]
    .map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** `sha256=<hex HMAC(timestamp + "." + rawBody)>` for x-auditor-signature. */
export async function signAuditorCallback(
  secret: string, timestamp: string, rawBody: string,
): Promise<string> {
  return `sha256=${await hmacSha256Hex(secret, `${timestamp}.${rawBody}`)}`;
}

export type AuditorCallbackAuth =
  | { ok: true; authMethod: "hmac" | "legacy"; timestampMs: number | null }
  | { ok: false; status: 503 | 401; reason: string };

/**
 * Authenticate a callback. When `x-auditor-signature` is present HMAC
 * is REQUIRED (a valid legacy header cannot rescue a bad signature):
 * signature must be sha256=<hex> of HMAC(timestamp.rawBody) and
 * `x-auditor-timestamp` (unix seconds or ms) must be within
 * AUDITOR_CALLBACK_WINDOW_MS of now. Without a signature header the
 * legacy `x-auditor-secret` header is accepted for compat; callers
 * record authMethod so legacy use stays visible/auditable.
 */
export async function verifyAuditorCallbackAuth(
  env: AuditorEnv,
  headers: { signature?: string | null; timestamp?: string | null;
    legacySecret?: string | null },
  rawBody: string,
  nowMs = Date.now(),
): Promise<AuditorCallbackAuth> {
  const secret = env.AUDITOR_CALLBACK_SECRET;
  if (!isNonEmpty(secret)) {
    return { ok: false, status: 503,
      reason: "Auditor callback is not enabled"
        + " (AUDITOR_CALLBACK_SECRET is not set)" };
  }
  const signature = headers.signature?.trim();
  if (!signature) {
    const legacy = verifyAuditorCallbackSecret(env, headers.legacySecret);
    return legacy.ok
      ? { ok: true, authMethod: "legacy", timestampMs: null }
      : legacy;
  }
  const tsRaw = headers.timestamp?.trim() ?? "";
  if (!/^\d{1,16}$/.test(tsRaw)) {
    return { ok: false, status: 401,
      reason: "x-auditor-timestamp is required with a signature" };
  }
  const tsNum = Number(tsRaw);
  const timestampMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
  if (Math.abs(nowMs - timestampMs) > AUDITOR_CALLBACK_WINDOW_MS) {
    return { ok: false, status: 401,
      reason: "Auditor callback timestamp outside the 5-minute window" };
  }
  const presented = signature.replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(presented)) {
    return { ok: false, status: 401, reason: "Invalid auditor signature" };
  }
  const expected = await hmacSha256Hex(secret, `${tsRaw}.${rawBody}`);
  if (!constantTimeEqual(presented, expected)) {
    return { ok: false, status: 401, reason: "Invalid auditor signature" };
  }
  return { ok: true, authMethod: "hmac", timestampMs };
}

/** Replay fingerprint for a callback claim (auditor_callbacks). */
export async function auditorCallbackFingerprint(
  authMethod: string, timestampHeader: string | null,
  signatureHeader: string | null, rawBody: string,
): Promise<string> {
  const bodyHash = await sha256HexBytes(rawBody);
  return sha256HexBytes(
    `${authMethod}:${timestampHeader ?? ""}`
    + `:${(signatureHeader ?? "").toLowerCase()}:${bodyHash}`);
}

/** Valid nonce / idempotency-key header value, or null. */
export function sanitizeAuditorNonce(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return /^[A-Za-z0-9._:-]{8,128}$/.test(v) ? v : null;
}

/**
 * Expiring download token: `<expSeconds>.<hmac>` over
 * `audit-source-download:<jobId>:<expSeconds>`. Bound to one job.
 */
export async function createAuditSourceDownloadToken(
  secret: string, jobId: string,
  ttlSeconds = AUDIT_SOURCE_DOWNLOAD_TTL_SECONDS,
  nowMs = Date.now(),
): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const mac = await hmacSha256Hex(
    secret, `audit-source-download:${jobId}:${exp}`);
  return `${exp}.${mac}`;
}

export async function verifyAuditSourceDownloadToken(
  secret: string | undefined, jobId: string,
  token: string | null | undefined, nowMs = Date.now(),
): Promise<boolean> {
  if (!isNonEmpty(secret) || typeof token !== "string") return false;
  const m = /^(\d{1,16})\.([0-9a-f]{64})$/.exec(token.trim());
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 < nowMs) return false;
  // Reject absurdly long-lived tokens even if correctly signed.
  if (exp - Math.floor(nowMs / 1000)
    > AUDIT_SOURCE_DOWNLOAD_TTL_SECONDS + 300) return false;
  const expected = await hmacSha256Hex(
    secret, `audit-source-download:${jobId}:${m[1]}`);
  return constantTimeEqual(m[2], expected);
}

/** Absolute download URL handed to the workflow as source_url. */
export function auditSourceDownloadUrl(
  origin: string, jobId: string, token: string,
): string {
  return `${origin.replace(/\/$/, "")}${AUDIT_SOURCE_DOWNLOAD_PATH}`
    + `/${encodeURIComponent(jobId)}?token=${encodeURIComponent(token)}`;
}

// ---------------------------------------------------------------------------
// Expanded callback rows (migration 0021): findings / tool executions /
// artifacts extracted from the already-sanitised callback arrays.
// ---------------------------------------------------------------------------

export interface AuditorFindingRow {
  fingerprint: string; tool: string; ruleId: string | null;
  severity: string; category: string | null; title: string;
  filePath: string | null; startLine: number | null;
  endLine: number | null; detailJson: string;
}
export interface AuditorToolExecutionRow {
  toolName: string; status: string; exitCode: number | null;
  version: string | null; reason: string | null;
  findingCount: number | null; durationMs: number | null;
  detailJson: string;
}
export interface AuditorArtifactRow {
  name: string; kind: string | null; url: string | null;
  sha256: string; sizeBytes: number | null; detailJson: string;
}

const str = (v: unknown, max = 500): string | null =>
  typeof v === "string" && v.trim() ? sanitizeAuditText(v, max).trim() : null;
const intOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null;

export function normalizeAuditorFindingRows(
  findings: unknown[],
): AuditorFindingRow[] {
  const rows: AuditorFindingRow[] = [];
  const seen = new Set<string>();
  for (const raw of findings.slice(0, MAX_AUDIT_FINDINGS)) {
    const f = isRecord(raw) ? raw : { title: raw };
    const tool = str(f.tool, 100) ?? "unknown";
    const ruleId = str(f.rule_id ?? f.ruleId ?? f.rule, 200);
    const sevRaw = (str(f.severity, 20) ?? "").toLowerCase();
    const severity = ["critical", "high", "medium", "low", "info"]
      .includes(sevRaw) ? sevRaw : "unknown";
    const title = str(f.title ?? f.message ?? f.name, 500)
      ?? "(untitled finding)";
    const filePath = str(f.file_path ?? f.filePath ?? f.file ?? f.path, 1000);
    const startLine = intOrNull(f.start_line ?? f.startLine ?? f.line);
    const fingerprint = (str(f.fingerprint, 256)
      ?? [tool, ruleId ?? "", filePath ?? "", startLine ?? "", title]
        .join("|")).slice(0, 512);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    rows.push({
      fingerprint, tool, ruleId, severity,
      category: str(f.category, 100), title, filePath, startLine,
      endLine: intOrNull(f.end_line ?? f.endLine),
      detailJson: JSON.stringify(f).slice(0, 4096),
    });
  }
  return rows;
}

export function normalizeAuditorToolRows(
  tools: unknown[],
): AuditorToolExecutionRow[] {
  const rows: AuditorToolExecutionRow[] = [];
  const seen = new Set<string>();
  for (const raw of tools.slice(0, MAX_AUDIT_TOOLS)) {
    const t = isRecord(raw) ? raw : { name: raw };
    const toolName = str(t.name ?? t.tool, 100);
    if (!toolName || seen.has(toolName)) continue;
    seen.add(toolName);
    const statusRaw = (str(t.status, 20) ?? "").toLowerCase();
    const status = ["completed", "skipped", "failed", "running"]
      .includes(statusRaw) ? statusRaw : "unknown";
    rows.push({
      toolName, status,
      exitCode: intOrNull(t.exit_code ?? t.exitCode),
      version: str(t.version, 100),
      reason: str(t.reason, 500),
      findingCount: intOrNull(t.finding_count ?? t.findingCount),
      durationMs: intOrNull(t.duration_ms ?? t.durationMs),
      detailJson: JSON.stringify(t).slice(0, 2048),
    });
  }
  return rows;
}

export function normalizeAuditorArtifactRows(
  artifacts: unknown[],
): AuditorArtifactRow[] {
  const rows: AuditorArtifactRow[] = [];
  const seen = new Set<string>();
  for (const raw of artifacts.slice(0, MAX_AUDIT_ARTIFACTS)) {
    const a = isRecord(raw) ? raw : { name: raw };
    const name = str(a.name, 256);
    if (!name) continue;
    const shaRaw = str(a.sha256, 64)?.toLowerCase() ?? "";
    const sha256 = /^[0-9a-f]{64}$/.test(shaRaw) ? shaRaw : "";
    const key = `${name}|${sha256}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let url = str(a.url, 2048);
    if (url) {
      try {
        const u = new URL(url);
        if (u.protocol !== "https:" || u.username || u.password) url = null;
      } catch { url = null; }
    }
    rows.push({
      name, kind: str(a.kind ?? a.type, 100), url, sha256,
      sizeBytes: intOrNull(a.size_bytes ?? a.sizeBytes ?? a.size),
      detailJson: JSON.stringify(a).slice(0, 2048),
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// GitHub App auth: RS256 JWT -> installation access token (cached).
// JWT: iss=app id, iat=now-60s (clock skew), exp=now+9min (< GitHub's
// 10-min max). Installation token is scoped to the auditor repo with
// actions:write only, cached in-isolate until 60s before expiry.
// Token/JWT/key values are never returned to API callers or logged.
// ---------------------------------------------------------------------------

const base64UrlEncode = (bytes: Uint8Array): string => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_")
    .replace(/=+$/, "");
};

/** DER length encoding (short + long form). */
function derLength(len: number): number[] {
  if (len < 128) return [len];
  const bytes: number[] = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return [0x80 | bytes.length, ...bytes];
}

/**
 * Wrap a PKCS#1 RSAPrivateKey DER (what GitHub issues, "BEGIN RSA
 * PRIVATE KEY") as PKCS#8, the only form WebCrypto importKey accepts:
 * SEQUENCE { INTEGER 0, SEQUENCE { OID rsaEncryption, NULL },
 *            OCTET STRING(pkcs1) }.
 */
export function pkcs1ToPkcs8Der(pkcs1: Uint8Array): Uint8Array {
  const algId = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7,
    0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const version = [0x02, 0x01, 0x00];
  const octet = [0x04, ...derLength(pkcs1.length)];
  const bodyLen = version.length + algId.length + octet.length
    + pkcs1.length;
  const out = new Uint8Array(1 + derLength(bodyLen).length + bodyLen);
  let off = 0;
  out[off++] = 0x30;
  for (const b of derLength(bodyLen)) out[off++] = b;
  out.set(version, off); off += version.length;
  out.set(algId, off); off += algId.length;
  out.set(octet, off); off += octet.length;
  out.set(pkcs1, off);
  return out;
}

/** Parse a PEM (or bare base64 DER) RSA private key to PKCS#8 DER. */
export function parseAuditorAppPrivateKey(
  pem: string,
): { ok: true; pkcs8: Uint8Array } | { ok: false; reason: string } {
  const text = pem.replace(/\\n/g, "\n").trim();
  const isPkcs1 = /BEGIN RSA PRIVATE KEY/.test(text);
  const b64 = text
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return { ok: false,
      reason: "GITHUB_AUDITOR_APP_PRIVATE_KEY is not a valid PEM key" };
  }
  let der: Uint8Array;
  try {
    const bin = atob(b64);
    der = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) der[i] = bin.charCodeAt(i);
  } catch {
    return { ok: false,
      reason: "GITHUB_AUDITOR_APP_PRIVATE_KEY is not valid base64" };
  }
  return { ok: true, pkcs8: isPkcs1 ? pkcs1ToPkcs8Der(der) : der };
}

/** RS256 GitHub App JWT (9-minute expiry). */
export async function createAuditorAppJwt(
  env: AuditorEnv, nowMs = Date.now(),
): Promise<{ ok: true; jwt: string } | { ok: false; reason: string }> {
  const appId = env.GITHUB_AUDITOR_APP_ID?.trim();
  const keyPem = env.GITHUB_AUDITOR_APP_PRIVATE_KEY;
  if (!appId || !isNonEmpty(keyPem)) {
    return { ok: false, reason: "GitHub App auth is not configured" };
  }
  const parsed = parseAuditorAppPrivateKey(keyPem);
  if (!parsed.ok) return parsed;
  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(new TextEncoder().encode(
    JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = base64UrlEncode(new TextEncoder().encode(
    JSON.stringify({ iat: nowSec - 60, exp: nowSec + 540, iss: appId })));
  const signingInput = `${header}.${payload}`;
  try {
    const key = await crypto.subtle.importKey(
      "pkcs8", parsed.pkcs8 as BufferSource,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5", key,
      new TextEncoder().encode(signingInput) as BufferSource));
    return { ok: true, jwt: `${signingInput}.${base64UrlEncode(sig)}` };
  } catch {
    return { ok: false,
      reason: "GITHUB_AUDITOR_APP_PRIVATE_KEY could not be imported"
        + " as an RSA private key" };
  }
}

interface CachedInstallationToken { token: string; expiresAtMs: number }
const installationTokenCache = new Map<string, CachedInstallationToken>();

const installationCacheKey = (env: AuditorEnv) =>
  `${env.GITHUB_AUDITOR_APP_ID?.trim()}:`
  + `${env.GITHUB_AUDITOR_INSTALLATION_ID?.trim()}:`
  + `${resolveAuditorRepo(env)}`;

export function clearAuditorInstallationTokenCache(
  env?: AuditorEnv,
): void {
  if (env) installationTokenCache.delete(installationCacheKey(env));
  else installationTokenCache.clear();
}

/**
 * Installation access token, cached in-isolate until 60s before its
 * GitHub expiry (~1h). Scoped to the auditor repository with
 * actions:write. Failures carry only a status + sanitized reason.
 */
export async function getAuditorInstallationToken(
  env: AuditorEnv,
  fetchFn: AuditorFetchLike = fetch as unknown as AuditorFetchLike,
  nowMs = Date.now(),
): Promise<{ ok: true; token: string; cached: boolean }
  | { ok: false; reason: string; status?: number }> {
  const cacheKey = installationCacheKey(env);
  const cached = installationTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs - 60_000 > nowMs) {
    return { ok: true, token: cached.token, cached: true };
  }
  const jwt = await createAuditorAppJwt(env, nowMs);
  if (!jwt.ok) return { ok: false, reason: jwt.reason };
  const installationId = env.GITHUB_AUDITOR_INSTALLATION_ID?.trim();
  const repoName = resolveAuditorRepo(env).split("/")[1];
  let res: { ok: boolean; status: number;
    json?: () => Promise<unknown> };
  try {
    res = await fetchFn(
      `https://api.github.com/app/installations/${installationId}`
      + "/access_tokens",
      { method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "GameVerse-API",
          authorization: `Bearer ${jwt.jwt}`,
        },
        body: JSON.stringify({
          repositories: [repoName],
          permissions: { actions: "write" },
        }) });
  } catch {
    return { ok: false,
      reason: "GitHub App installation token request failed (network)" };
  }
  if (!res.ok || res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status,
      reason: `GitHub App installation token exchange answered`
        + ` ${res.status}` };
  }
  let data: unknown = null;
  try { data = res.json ? await res.json() : null; } catch { data = null; }
  const token = isRecord(data) && typeof data.token === "string"
    ? data.token : "";
  if (!token) {
    return { ok: false, status: res.status,
      reason: "GitHub App installation token response had no token" };
  }
  const expiresAtMs = isRecord(data)
    && typeof data.expires_at === "string"
    && Number.isFinite(Date.parse(data.expires_at))
    ? Date.parse(data.expires_at)
    : nowMs + 55 * 60 * 1000; // GitHub tokens live ~1h
  installationTokenCache.set(cacheKey, { token, expiresAtMs });
  return { ok: true, token, cached: false };
}

/** Signed (HMAC-token) job-scoped source download URL; alias of
 *  auditSourceDownloadUrl with the job-scope naming. */
export const buildSignedAuditSourceDownloadUrl = auditSourceDownloadUrl;
