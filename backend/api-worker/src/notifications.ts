/**
 * In-app notifications (migration 0017): pure validation/normalisation.
 *
 * This is an in-app inbox only — there is NO push provider (no FCM/APNs/
 * WebPush) wired, and nothing here claims delivery outside the app.
 * Notifications are created server-side by platform events (friend
 * request/accept, room invite, gift received); clients can only list
 * their own and mark them read. Title/body are server-generated and
 * length-bounded; `data` is a small JSON object of ids for deep-linking
 * (never invite codes or secrets).
 */

export const NOTIFICATION_TYPES = [
  "friend_request", "friend_accepted", "room_invite", "gift_received",
  "system",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const MAX_NOTIFICATION_TITLE = 120;
export const MAX_NOTIFICATION_BODY = 500;
export const MAX_NOTIFICATION_DATA_BYTES = 1024;
export const MAX_NOTIFICATION_PAGE = 100;

export interface NotificationInput {
  userId: string; // recipient
  actorId?: string | null;
  type: NotificationType;
  title: string;
  body?: string;
  data?: Record<string, unknown>;
}

export interface NormalizedNotification {
  userId: string;
  actorId: string | null;
  type: NotificationType;
  title: string;
  body: string;
  dataJson: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= 128;

/** Validate + normalise a server-side notification; null = do not store. */
export function normalizeNotification(
  input: unknown,
): NormalizedNotification | null {
  if (!isRecord(input)) return null;
  if (!isId(input.userId)) return null;
  if (input.actorId !== undefined && input.actorId !== null
    && !isId(input.actorId)) return null;
  // Never notify yourself about your own action.
  if (input.actorId != null && input.actorId === input.userId) return null;
  if (!(NOTIFICATION_TYPES as readonly string[]).includes(input.type as string)) {
    return null;
  }
  if (typeof input.title !== "string") return null;
  const title = input.title.trim();
  if (title.length < 1 || title.length > MAX_NOTIFICATION_TITLE) return null;
  const body = input.body === undefined ? "" : input.body;
  if (typeof body !== "string" || body.length > MAX_NOTIFICATION_BODY) {
    return null;
  }
  const data = input.data === undefined ? {} : input.data;
  if (!isRecord(data)) return null;
  let dataJson: string;
  try { dataJson = JSON.stringify(data); } catch { return null; }
  if (new TextEncoder().encode(dataJson).length > MAX_NOTIFICATION_DATA_BYTES) {
    return null;
  }
  return {
    userId: input.userId,
    actorId: (input.actorId as string | null | undefined) ?? null,
    type: input.type as NotificationType,
    title,
    body,
    dataJson,
  };
}

/**
 * Parse ?limit&offset. Non-numeric values are an error (the client has a
 * bug worth surfacing); out-of-range numbers are clamped.
 */
export function parsePagination(
  limitRaw: string | null, offsetRaw: string | null,
  defaultLimit = 20, maxLimit = MAX_NOTIFICATION_PAGE,
): { ok: true; limit: number; offset: number } | { ok: false; reason: string } {
  const parse = (raw: string | null, fallback: number): number | null => {
    if (raw === null || raw === "") return fallback;
    if (!/^\d+$/.test(raw)) return null;
    return Number(raw);
  };
  const limit = parse(limitRaw, defaultLimit);
  const offset = parse(offsetRaw, 0);
  if (limit === null) return { ok: false, reason: "limit must be a non-negative integer" };
  if (offset === null) return { ok: false, reason: "offset must be a non-negative integer" };
  return {
    ok: true,
    limit: Math.max(1, Math.min(maxLimit, limit)),
    offset: Math.min(10_000, offset),
  };
}

export interface NotificationRow {
  id: string;
  user_id: string;
  actor_id: string | null;
  type: string;
  title: string;
  body: string;
  data_json: string;
  is_read: number;
  read_at: string | null;
  created_at: string;
}

/** Row -> API view. Corrupt data_json degrades to {} rather than failing. */
export function publicNotification(r: NotificationRow) {
  let data: unknown = {};
  try {
    const parsed = JSON.parse(r.data_json) as unknown;
    if (isRecord(parsed)) data = parsed;
  } catch { /* keep {} */ }
  return {
    id: r.id,
    type: r.type,
    title: r.title,
    body: r.body,
    data,
    actorId: r.actor_id,
    isRead: r.is_read === 1,
    readAt: r.read_at,
    createdAt: r.created_at,
  };
}
