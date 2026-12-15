/**
 * Email + captcha design code — DISABLED BY DEFAULT.
 *
 * Nothing here sends mail or calls a captcha provider unless the owner
 * explicitly enables it in the Worker environment:
 *
 *   Email:   EMAIL_ENABLED="true"  AND EMAIL_PROVIDER (any label)
 *            AND EMAIL_API_KEY (Worker secret) AND EMAIL_FROM
 *            AND EMAIL_API_URL (https endpoint accepting the generic
 *            JSON shape built by buildEmailSendRequest:
 *            POST {from,to,subject,text} with `Authorization: Bearer
 *            <EMAIL_API_KEY>`; any 2xx = accepted). The owner picks /
 *            adapts the provider behind that endpoint; no vendor is
 *            baked in and no key is ever committed.
 *   Captcha: CAPTCHA_ENABLED="true" AND CAPTCHA_SECRET_KEY (or
 *            TURNSTILE_SECRET_KEY) as a Worker secret. Provider is
 *            Cloudflare Turnstile's siteverify API (request builder +
 *            response parser below; fetch is injectable for tests).
 *
 * Any other flag value ("1", "yes", "TRUE", unset) or a missing secret
 * means DISABLED: status reports enabled:false honestly and the send /
 * verify helpers return a disabled no-op result without any network
 * call. Login/register do NOT require captcha or a verified email —
 * enabling enforcement later is a separate owner decision.
 *
 * Tokens (email verification / password reset): plaintext is generated
 * once and only ever sent by email; storage holds only its SHA-256
 * hash (existing tables: email_verifications (0001) /
 * password_reset_tokens (0008)). Tokens are purpose-bound, expiring and single-use
 * (caller deletes / marks used in the same write that grants access).
 */
import { constantTimeEqual, sha256HexBytes } from "./security-hardening.ts";

export interface EmailCaptchaEnv {
  EMAIL_ENABLED?: string;
  EMAIL_PROVIDER?: string;
  EMAIL_API_KEY?: string;
  EMAIL_API_URL?: string;
  EMAIL_FROM?: string;
  CAPTCHA_ENABLED?: string;
  CAPTCHA_PROVIDER?: string;
  CAPTCHA_SECRET_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  CAPTCHA_EXPECTED_HOSTNAME?: string;
}

/** Injectable fetch (tests pass a fake; the Worker passes global fetch). */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const isNonEmpty = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
const EMAIL_RE = /^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/;

// ---------------------------------------------------------------------------
// Config resolution / status (never includes secret values)
// ---------------------------------------------------------------------------

export interface FeatureConfig {
  enabled: boolean;
  /** Provider label, only when enabled; null while disabled. */
  provider: string | null;
  /** Why it is disabled (or "enabled"); safe to show the owner. */
  reason: string;
}

export function resolveEmailConfig(env: EmailCaptchaEnv): FeatureConfig {
  if (env.EMAIL_ENABLED !== "true") {
    return { enabled: false, provider: null,
      reason: 'EMAIL_ENABLED is not exactly "true"' };
  }
  if (!isNonEmpty(env.EMAIL_PROVIDER)) {
    return { enabled: false, provider: null, reason: "EMAIL_PROVIDER is not set" };
  }
  if (!isNonEmpty(env.EMAIL_API_KEY)) {
    return { enabled: false, provider: null,
      reason: "EMAIL_API_KEY secret is not set" };
  }
  if (!isNonEmpty(env.EMAIL_FROM) || !EMAIL_RE.test(env.EMAIL_FROM.trim())) {
    return { enabled: false, provider: null,
      reason: "EMAIL_FROM is not a valid email address" };
  }
  let url: URL;
  try { url = new URL(env.EMAIL_API_URL ?? ""); } catch {
    return { enabled: false, provider: null, reason: "EMAIL_API_URL is not set" };
  }
  if (url.protocol !== "https:") {
    return { enabled: false, provider: null,
      reason: "EMAIL_API_URL must be https" };
  }
  return { enabled: true, provider: env.EMAIL_PROVIDER.trim(), reason: "enabled" };
}

export function captchaSecret(env: EmailCaptchaEnv): string | null {
  if (isNonEmpty(env.CAPTCHA_SECRET_KEY)) return env.CAPTCHA_SECRET_KEY;
  if (isNonEmpty(env.TURNSTILE_SECRET_KEY)) return env.TURNSTILE_SECRET_KEY;
  return null;
}

export function resolveCaptchaConfig(env: EmailCaptchaEnv): FeatureConfig {
  if (env.CAPTCHA_ENABLED !== "true") {
    return { enabled: false, provider: null,
      reason: 'CAPTCHA_ENABLED is not exactly "true"' };
  }
  const provider = (env.CAPTCHA_PROVIDER ?? "turnstile").trim().toLowerCase();
  if (provider !== "turnstile") {
    return { enabled: false, provider: null,
      reason: `captcha provider "${provider}" is not implemented (turnstile only)` };
  }
  if (!captchaSecret(env)) {
    return { enabled: false, provider: null,
      reason: "CAPTCHA_SECRET_KEY secret is not set" };
  }
  return { enabled: true, provider: "turnstile", reason: "enabled" };
}

/** Public status: booleans + provider labels only, never secrets. */
export function emailCaptchaStatus(env: EmailCaptchaEnv) {
  const email = resolveEmailConfig(env);
  const captcha = resolveCaptchaConfig(env);
  return {
    email: { enabled: email.enabled, provider: email.provider },
    captcha: { enabled: captcha.enabled, provider: captcha.provider },
  };
}

// ---------------------------------------------------------------------------
// Email sending (provider-agnostic generic-HTTP shape)
// ---------------------------------------------------------------------------

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export type EmailSendResult =
  | { ok: true; provider: string }
  | { ok: false; disabled: boolean; reason: string };

export const MAX_EMAIL_SUBJECT = 200;
export const MAX_EMAIL_TEXT = 20_000;

export function validateEmailMessage(msg: unknown): string | null {
  if (typeof msg !== "object" || msg === null) return "message must be an object";
  const m = msg as Record<string, unknown>;
  if (!isNonEmpty(m.to) || !EMAIL_RE.test(m.to.trim()) || m.to.length > 254) {
    return "to must be a valid email address";
  }
  if (!isNonEmpty(m.subject) || m.subject.length > MAX_EMAIL_SUBJECT
    || /[\r\n]/.test(m.subject)) {
    return `subject must be 1-${MAX_EMAIL_SUBJECT} characters without newlines`;
  }
  if (!isNonEmpty(m.text) || m.text.length > MAX_EMAIL_TEXT) {
    return `text must be 1-${MAX_EMAIL_TEXT} characters`;
  }
  return null;
}

/**
 * Generic provider request. The API key goes only in the Authorization
 * header of this request — never log the returned object.
 */
export function buildEmailSendRequest(
  env: EmailCaptchaEnv, message: EmailMessage,
): { url: string; init: { method: string; headers: Record<string, string>; body: string } } {
  return {
    url: env.EMAIL_API_URL as string,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.EMAIL_API_KEY}`,
      },
      body: JSON.stringify({
        from: (env.EMAIL_FROM as string).trim(),
        to: message.to.trim(),
        subject: message.subject,
        text: message.text,
      }),
    },
  };
}

/**
 * Send via the configured provider. Disabled config = honest no-op
 * (no network call, ok:false, disabled:true) — callers must not tell
 * the user an email was sent.
 */
export async function sendEmail(
  env: EmailCaptchaEnv,
  message: EmailMessage,
  fetchFn: FetchLike = fetch as unknown as FetchLike,
): Promise<EmailSendResult> {
  const config = resolveEmailConfig(env);
  if (!config.enabled) {
    return { ok: false, disabled: true,
      reason: `email is disabled (${config.reason})` };
  }
  const invalid = validateEmailMessage(message);
  if (invalid) return { ok: false, disabled: false, reason: invalid };
  const { url, init } = buildEmailSendRequest(env, message);
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchFn(url, init);
  } catch {
    return { ok: false, disabled: false, reason: "email provider unreachable" };
  }
  if (!res.ok) {
    return { ok: false, disabled: false,
      reason: `email provider returned HTTP ${res.status}` };
  }
  return { ok: true, provider: config.provider as string };
}

// ---------------------------------------------------------------------------
// Captcha (Turnstile siteverify: builder + parser + injectable verify)
// ---------------------------------------------------------------------------

export const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const MAX_CAPTCHA_TOKEN_LENGTH = 2048;

export interface CaptchaProvider {
  verify(token: unknown, remoteIp?: string): Promise<CaptchaVerifyResult>;
}

export type CaptchaVerifyResult =
  | { ok: true; hostname: string | null; action: string | null }
  | { ok: false; disabled: boolean; reason: string; errorCodes: string[] };

/** Form-encoded siteverify request. Secret only in the body; never log it. */
export function buildTurnstileVerifyRequest(
  secret: string, token: string, remoteIp?: string,
): { url: string; init: { method: string; headers: Record<string, string>; body: string } } {
  const params = new URLSearchParams({ secret, response: token });
  if (isNonEmpty(remoteIp)) params.set("remoteip", remoteIp);
  return {
    url: TURNSTILE_VERIFY_URL,
    init: {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    },
  };
}

/** Parse a siteverify JSON body. Anything unexpected fails closed. */
export function parseTurnstileVerifyResponse(
  body: unknown, expectedHostname?: string,
): CaptchaVerifyResult {
  if (typeof body !== "object" || body === null) {
    return { ok: false, disabled: false, reason: "captcha response malformed",
      errorCodes: [] };
  }
  const b = body as Record<string, unknown>;
  const errorCodes = Array.isArray(b["error-codes"])
    ? b["error-codes"].filter((c): c is string => typeof c === "string")
    : [];
  if (b.success !== true) {
    return { ok: false, disabled: false, reason: "captcha verification failed",
      errorCodes };
  }
  const hostname = typeof b.hostname === "string" ? b.hostname : null;
  if (isNonEmpty(expectedHostname) && hostname !== expectedHostname) {
    return { ok: false, disabled: false,
      reason: "captcha hostname mismatch", errorCodes };
  }
  return { ok: true, hostname,
    action: typeof b.action === "string" ? b.action : null };
}

/**
 * Verify a captcha token. Disabled config = honest no-op result
 * (ok:false, disabled:true, no network call) so callers can tell
 * "not configured" apart from "user failed the challenge".
 */
export async function verifyCaptcha(
  env: EmailCaptchaEnv,
  token: unknown,
  opts: { fetchFn?: FetchLike; remoteIp?: string } = {},
): Promise<CaptchaVerifyResult> {
  const config = resolveCaptchaConfig(env);
  if (!config.enabled) {
    return { ok: false, disabled: true,
      reason: `captcha is disabled (${config.reason})`, errorCodes: [] };
  }
  if (!isNonEmpty(token) || token.length > MAX_CAPTCHA_TOKEN_LENGTH) {
    return { ok: false, disabled: false, reason: "captcha token missing",
      errorCodes: ["missing-input-response"] };
  }
  const fetchFn = opts.fetchFn ?? (fetch as unknown as FetchLike);
  const { url, init } = buildTurnstileVerifyRequest(
    captchaSecret(env) as string, token, opts.remoteIp);
  let body: unknown;
  try {
    const res = await fetchFn(url, init);
    body = await res.json();
  } catch {
    return { ok: false, disabled: false,
      reason: "captcha provider unreachable", errorCodes: [] };
  }
  return parseTurnstileVerifyResponse(body, env.CAPTCHA_EXPECTED_HOSTNAME);
}

// ---------------------------------------------------------------------------
// Verification / reset tokens (hashed, single-use, expiring)
// ---------------------------------------------------------------------------

export type AuthTokenPurpose = "email_verify" | "password_reset";

export const AUTH_TOKEN_TTL_MS: Record<AuthTokenPurpose, number> = {
  email_verify: 24 * 60 * 60 * 1000,
  password_reset: 60 * 60 * 1000,
};
const MAX_AUTH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthTokenRecord {
  purpose: AuthTokenPurpose;
  /** SHA-256 hex of the full plaintext token. Plaintext is never stored. */
  tokenHash: string;
  createdAtMs: number;
  expiresAtMs: number;
  usedAtMs: number | null;
}

const TOKEN_RE = /^gv1\.(email_verify|password_reset)\.([0-9a-f]{64})$/;

export function parseAuthToken(token: unknown):
  { purpose: AuthTokenPurpose } | null {
  if (typeof token !== "string") return null;
  const m = TOKEN_RE.exec(token.trim());
  return m ? { purpose: m[1] as AuthTokenPurpose } : null;
}

export async function hashAuthToken(token: string): Promise<string> {
  return sha256HexBytes(token.trim());
}

/**
 * Mint a token: returns the plaintext (email it once, never store/log
 * it) plus the record to persist (hash only).
 */
export async function generateAuthToken(
  purpose: AuthTokenPurpose,
  nowMs = Date.now(),
  ttlMs: number = AUTH_TOKEN_TTL_MS[purpose],
): Promise<{ token: string; record: AuthTokenRecord }> {
  if (!Number.isFinite(nowMs) || nowMs < 0) throw new Error("invalid time");
  const ttl = Math.min(Math.max(Math.floor(ttlMs), 60_000), MAX_AUTH_TOKEN_TTL_MS);
  const secret = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const token = `gv1.${purpose}.${secret}`;
  return {
    token,
    record: {
      purpose,
      tokenHash: await hashAuthToken(token),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + ttl,
      usedAtMs: null,
    },
  };
}

export type AuthTokenCheck =
  | { ok: true }
  | { ok: false;
      code: "malformed" | "wrong_purpose" | "mismatch" | "expired" | "used" };

/** Check a presented token against its stored record (constant-time hash). */
export async function evaluateAuthToken(
  record: AuthTokenRecord, presentedToken: unknown, nowMs = Date.now(),
): Promise<AuthTokenCheck> {
  const parsed = parseAuthToken(presentedToken);
  if (!parsed) return { ok: false, code: "malformed" };
  if (parsed.purpose !== record.purpose) {
    return { ok: false, code: "wrong_purpose" };
  }
  const hash = await hashAuthToken(presentedToken as string);
  if (!constantTimeEqual(hash, record.tokenHash.toLowerCase())) {
    return { ok: false, code: "mismatch" };
  }
  if (record.usedAtMs !== null) return { ok: false, code: "used" };
  if (nowMs >= record.expiresAtMs) return { ok: false, code: "expired" };
  return { ok: true };
}

/**
 * Verify + consume. On success the caller MUST persist
 * `record` (usedAtMs set) — or delete the row — in the same write
 * that grants access, or the token stays reusable until expiry.
 */
export async function consumeAuthToken(
  record: AuthTokenRecord, presentedToken: unknown, nowMs = Date.now(),
): Promise<{ ok: true; record: AuthTokenRecord }
  | { ok: false; code: Exclude<AuthTokenCheck, { ok: true }>["code"] }> {
  const check = await evaluateAuthToken(record, presentedToken, nowMs);
  if (!check.ok) return check;
  return { ok: true, record: { ...record, usedAtMs: nowMs } };
}

// ---------------------------------------------------------------------------
// Rate-limit hooks (pure decision; caller owns the counter storage)
// ---------------------------------------------------------------------------

export const AUTH_RATE_LIMITS = {
  emailVerifyRequest: { limit: 5, windowMs: 60 * 60 * 1000 },
  passwordResetRequest: { limit: 5, windowMs: 60 * 60 * 1000 },
  passwordResetConfirm: { limit: 10, windowMs: 60 * 60 * 1000 },
  captchaVerify: { limit: 30, windowMs: 60 * 1000 },
} as const;
export type AuthRateAction = keyof typeof AUTH_RATE_LIMITS;

/** Normalised limiter key. Hash it before persisting (contains an email/IP). */
export function authRateLimitKey(action: AuthRateAction, identifier: string): string {
  return `${action}:${identifier.trim().toLowerCase().slice(0, 254)}`;
}

export async function hashedAuthRateLimitKey(
  action: AuthRateAction, identifier: string,
): Promise<string> {
  return `${action}:${await sha256HexBytes(authRateLimitKey(action, identifier))}`;
}

/**
 * Fixed-window decision: `count` attempts already made in the window
 * that started at `windowStartMs`. Pure — storage (in-isolate map,
 * D1, KV) is the caller's choice.
 */
export function evaluateRateLimit(input: {
  action: AuthRateAction;
  count: number;
  windowStartMs: number;
  nowMs: number;
}): { allowed: boolean; remaining: number; retryAfterMs: number; resetAtMs: number } {
  const { limit, windowMs } = AUTH_RATE_LIMITS[input.action];
  const resetAtMs = input.windowStartMs + windowMs;
  if (input.nowMs >= resetAtMs) {
    return { allowed: true, remaining: limit - 1, retryAfterMs: 0,
      resetAtMs: input.nowMs + windowMs };
  }
  const allowed = input.count < limit;
  return {
    allowed,
    remaining: Math.max(0, limit - input.count - (allowed ? 1 : 0)),
    retryAfterMs: allowed ? 0 : resetAtMs - input.nowMs,
    resetAtMs,
  };
}
