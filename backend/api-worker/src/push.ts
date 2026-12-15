/**
 * Push notifications — design code, DISABLED BY DEFAULT.
 *
 * There is no push provider wired (no FCM/APNs/WebPush account, no
 * keys), and nothing here pretends otherwise:
 *
 *   - Push is enabled only when the owner explicitly configures the
 *     Worker environment: PUSH_ENABLED="true" (exactly) AND
 *     PUSH_PROVIDER (any label) AND PUSH_API_KEY (Worker secret) AND
 *     PUSH_API_URL (https endpoint accepting the generic JSON shape
 *     built by buildPushSendRequest; any 2xx = accepted by that
 *     endpoint). The owner picks/adapts the real provider (FCM, APNs,
 *     WebPush, a relay...) behind that endpoint; no vendor is baked
 *     in and no key is ever committed. Any other flag value or a
 *     missing secret means DISABLED.
 *   - While disabled, subscription registration answers 503 and stores
 *     NOTHING (we do not collect device tokens we cannot use), and
 *     sendPush returns a disabled no-op without any network call.
 *     In-app notifications (notifications.ts, migration 0017) remain
 *     the only delivery channel.
 *   - A send is only ever reported ok when the configured endpoint
 *     answered 2xx. Failures, timeouts and non-2xx are reported as
 *     failures — never as "sent".
 *
 * Subscriptions (migration 0019 push_subscriptions): a device token /
 * WebPush endpoint is credential-equivalent. It is stored server-side
 * (a future sender needs the real value, so it cannot be one-way
 * hashed like a password; token_hash exists only for dedupe/lookup),
 * is never returned by any API, never logged, and a subscription can
 * be listed (metadata only) and deleted by its owner even while push
 * is disabled, so tokens are never stranded.
 */
import {
  MAX_NOTIFICATION_TITLE, MAX_NOTIFICATION_BODY,
  MAX_NOTIFICATION_DATA_BYTES,
} from "./notifications.ts";

export interface PushEnv {
  PUSH_ENABLED?: string;
  PUSH_PROVIDER?: string;
  PUSH_API_KEY?: string;
  PUSH_API_URL?: string;
}

/** Injectable fetch (tests pass a fake; the Worker passes global fetch). */
export type PushFetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const PUSH_PLATFORMS = ["android", "ios", "web"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;
export const MAX_PUSH_TOKEN_LENGTH = 4096;
export const MIN_PUSH_TOKEN_LENGTH = 16;
export const MAX_PUSH_DEVICE_LABEL = 64;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmpty = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;

// ---------------------------------------------------------------------------
// Config resolution / status (never includes secret values)
// ---------------------------------------------------------------------------

export interface PushConfig {
  enabled: boolean;
  /** Provider label, only when enabled; null while disabled. */
  provider: string | null;
  /** Why it is disabled (or "enabled"); safe to show the owner. */
  reason: string;
}

export function resolvePushConfig(env: PushEnv): PushConfig {
  if (env.PUSH_ENABLED !== "true") {
    return { enabled: false, provider: null,
      reason: 'PUSH_ENABLED is not exactly "true"' };
  }
  if (!isNonEmpty(env.PUSH_PROVIDER)) {
    return { enabled: false, provider: null,
      reason: "PUSH_PROVIDER is not set" };
  }
  if (!isNonEmpty(env.PUSH_API_KEY)) {
    return { enabled: false, provider: null,
      reason: "PUSH_API_KEY secret is not set" };
  }
  let url: URL;
  try { url = new URL(env.PUSH_API_URL ?? ""); } catch {
    return { enabled: false, provider: null,
      reason: "PUSH_API_URL is not set" };
  }
  if (url.protocol !== "https:") {
    return { enabled: false, provider: null,
      reason: "PUSH_API_URL must be https" };
  }
  return { enabled: true, provider: env.PUSH_PROVIDER.trim(),
    reason: "enabled" };
}

/** Public status: boolean + provider label only, never secrets. */
export function pushStatus(env: PushEnv) {
  const config = resolvePushConfig(env);
  return { enabled: config.enabled, provider: config.provider };
}

// ---------------------------------------------------------------------------
// Subscription validation
// ---------------------------------------------------------------------------

export interface PushSubscriptionInput {
  platform: PushPlatform;
  /** FCM/APNs device token, or the WebPush endpoint URL for "web". */
  token: string;
  /** WebPush subscription keys (required for "web", ignored otherwise). */
  keys?: { p256dh: string; auth: string };
  deviceLabel?: string;
}

export interface NormalizedPushSubscription {
  platform: PushPlatform;
  token: string;
  keysJson: string | null;
  deviceLabel: string;
}

// FCM tokens use letters/digits plus : _ - . ; APNs tokens are hex.
// Anything with whitespace/control characters is rejected outright so
// a token can never smuggle headers or log lines.
const DEVICE_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9:_.\-]*$/;
const BASE64URL_RE = /^[A-Za-z0-9_\-]+={0,2}$/;

/**
 * Validate + normalise a client subscription registration.
 * Returns { ok: true, subscription } or { ok: false, reason }.
 * The token itself is never echoed back in errors or API responses.
 */
export function validatePushSubscription(
  input: unknown,
): { ok: true; subscription: NormalizedPushSubscription }
  | { ok: false; reason: string } {
  if (!isRecord(input)) return { ok: false, reason: "body must be an object" };
  if (!(PUSH_PLATFORMS as readonly string[]).includes(input.platform as string)) {
    return { ok: false,
      reason: `platform must be one of ${PUSH_PLATFORMS.join(", ")}` };
  }
  const platform = input.platform as PushPlatform;
  const token = input.token;
  if (typeof token !== "string"
    || token.length < MIN_PUSH_TOKEN_LENGTH
    || token.length > MAX_PUSH_TOKEN_LENGTH
    || /[\s\x00-\x1f\x7f]/.test(token)) {
    return { ok: false, reason: "token is missing or malformed" };
  }
  let keysJson: string | null = null;
  if (platform === "web") {
    // WebPush: token is the push-service endpoint URL (https only),
    // and the subscription keys are required to encrypt payloads.
    let endpoint: URL;
    try { endpoint = new URL(token); } catch {
      return { ok: false, reason: "web token must be an https endpoint URL" };
    }
    if (endpoint.protocol !== "https:") {
      return { ok: false, reason: "web token must be an https endpoint URL" };
    }
    const keys = input.keys;
    if (!isRecord(keys)
      || typeof keys.p256dh !== "string" || !BASE64URL_RE.test(keys.p256dh)
      || keys.p256dh.length < 20 || keys.p256dh.length > 512
      || typeof keys.auth !== "string" || !BASE64URL_RE.test(keys.auth)
      || keys.auth.length < 8 || keys.auth.length > 256) {
      return { ok: false,
        reason: "web subscriptions require base64url keys {p256dh, auth}" };
    }
    keysJson = JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth });
  } else if (!DEVICE_TOKEN_RE.test(token)) {
    return { ok: false, reason: "token is missing or malformed" };
  }
  const deviceLabel = input.deviceLabel === undefined
    ? "" : input.deviceLabel;
  if (typeof deviceLabel !== "string"
    || deviceLabel.length > MAX_PUSH_DEVICE_LABEL
    || /[\x00-\x1f\x7f]/.test(deviceLabel)) {
    return { ok: false,
      reason: `deviceLabel must be a string of at most ${MAX_PUSH_DEVICE_LABEL} characters` };
  }
  return { ok: true, subscription: {
    platform, token, keysJson, deviceLabel: deviceLabel.trim() } };
}

export interface PushSubscriptionRow {
  id: string;
  user_id: string;
  platform: string;
  device_label: string;
  created_at: string;
  updated_at: string;
  last_seen_at: string | null;
}

/** Row -> API view. Token, keys and token hash are NEVER exposed. */
export function publicPushSubscription(r: PushSubscriptionRow) {
  return {
    id: r.id,
    platform: r.platform,
    deviceLabel: r.device_label,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    lastSeenAt: r.last_seen_at,
  };
}

// ---------------------------------------------------------------------------
// Sending (only through an owner-configured provider endpoint)
// ---------------------------------------------------------------------------

export interface PushMessage {
  title: string;
  body?: string;
  /** Small deep-link ids only (never invite codes or secrets). */
  data?: Record<string, unknown>;
}

export type PushSendResult =
  | { ok: true; provider: string; status: number }
  | { ok: false; disabled: true; reason: string }
  | { ok: false; disabled: false; reason: string; status?: number };

/** Validate a server-side push message; null = do not send. */
export function validatePushMessage(
  message: unknown,
): { title: string; body: string; data: Record<string, unknown> } | null {
  if (!isRecord(message)) return null;
  if (typeof message.title !== "string") return null;
  const title = message.title.trim();
  if (title.length < 1 || title.length > MAX_NOTIFICATION_TITLE) return null;
  const body = message.body === undefined ? "" : message.body;
  if (typeof body !== "string" || body.length > MAX_NOTIFICATION_BODY) {
    return null;
  }
  const data = message.data === undefined ? {} : message.data;
  if (!isRecord(data)) return null;
  let dataJson: string;
  try { dataJson = JSON.stringify(data); } catch { return null; }
  if (new TextEncoder().encode(dataJson).length
    > MAX_NOTIFICATION_DATA_BYTES) return null;
  return { title, body, data };
}

/**
 * Generic provider request shape (owner adapts their provider behind
 * PUSH_API_URL): POST {provider, platform, token, keys?, notification:
 * {title, body, data}} with `Authorization: Bearer <PUSH_API_KEY>`.
 * The token goes only to that configured endpoint.
 */
export function buildPushSendRequest(
  env: PushEnv,
  subscription: NormalizedPushSubscription,
  message: { title: string; body: string; data: Record<string, unknown> },
): { url: string; init: { method: string;
    headers: Record<string, string>; body: string } } | null {
  const config = resolvePushConfig(env);
  if (!config.enabled) return null;
  let keys: unknown;
  if (subscription.keysJson) {
    try { keys = JSON.parse(subscription.keysJson); } catch { keys = undefined; }
  }
  return {
    url: env.PUSH_API_URL as string,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.PUSH_API_KEY}`,
      },
      body: JSON.stringify({
        provider: config.provider,
        platform: subscription.platform,
        token: subscription.token,
        ...(keys !== undefined ? { keys } : {}),
        notification: message,
      }),
    },
  };
}

/**
 * Send one push through the configured provider endpoint.
 * Disabled (the default): returns { ok: false, disabled: true }
 * WITHOUT any network call — delivery is never faked. Enabled: ok
 * only on a 2xx answer from the endpoint; anything else is a failure
 * the caller can log/retry. Callers should delete a subscription when
 * their provider reports the token permanently invalid (future work
 * once a real provider exists).
 */
export async function sendPush(
  env: PushEnv,
  subscription: NormalizedPushSubscription,
  message: PushMessage,
  fetchFn: PushFetchLike = fetch as unknown as PushFetchLike,
): Promise<PushSendResult> {
  const config = resolvePushConfig(env);
  if (!config.enabled) {
    return { ok: false, disabled: true,
      reason: `push is disabled (${config.reason})` };
  }
  const valid = validatePushMessage(message);
  if (!valid) {
    return { ok: false, disabled: false, reason: "invalid push message" };
  }
  const request = buildPushSendRequest(env, subscription, valid);
  if (!request) {
    return { ok: false, disabled: true, reason: "push is disabled" };
  }
  try {
    const res = await fetchFn(request.url, request.init);
    if (res.ok && res.status >= 200 && res.status < 300) {
      return { ok: true, provider: config.provider as string,
        status: res.status };
    }
    return { ok: false, disabled: false, status: res.status,
      reason: `push provider answered ${res.status}` };
  } catch {
    return { ok: false, disabled: false,
      reason: "push provider request failed" };
  }
}
