/** Pure security helpers (Phase 3-4): CSRF/origin, token source, rate prune. */
export const DEFAULT_ORIGINS = [
  "https://gameverse-website.pages.dev",
  "https://localhost",
  "capacitor://localhost",
  "http://localhost",
] as const;

export function allowedOrigins(envOrigin?: string): Set<string> {
  return new Set([envOrigin ?? DEFAULT_ORIGINS[0], ...DEFAULT_ORIGINS.slice(1)]);
}
export function isAllowedOrigin(origin: string, envOrigin?: string): boolean {
  return allowedOrigins(envOrigin).has(origin);
}

/**
 * CSRF guard: cookie-authenticated mutating requests must come from an
 * allowed origin (or same-origin fetch metadata). Bearer-token requests are
 * not ambient credentials, so they are exempt. Requests with no cookie are
 * not cookie-authenticated. Missing Origin + Sec-Fetch-Site: cross-site is
 * blocked; missing both (non-browser clients) is allowed only without cookie
 * handled above — with a cookie and no origin metadata we fail closed for
 * browser-like user agents is overkill, so allow (SameSite=Lax already
 * withholds the cookie on cross-site POSTs in modern browsers).
 */
export function csrfBlocked(req: Request, envOrigin?: string): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return false;
  if (req.headers.get("authorization")?.startsWith("Bearer ")) return false;
  const cookie = req.headers.get("cookie") ?? "";
  if (!/(?:^|;\s*)gv_session=/.test(cookie)) return false;
  const origin = req.headers.get("origin");
  if (origin) return !isAllowedOrigin(origin, envOrigin);
  const site = req.headers.get("sec-fetch-site");
  return site === "cross-site";
}

/** Query-string tokens leak into logs/history: only the room WebSocket
 *  upgrade (which cannot set headers in browsers) may use one. */
export function queryTokenAllowed(pathname: string): boolean {
  return /^\/api\/games\/[^/]+\/room\/ws$/.test(pathname);
}

export function pruneRateBuckets(
  buckets: Map<string, { n: number; reset: number }>,
  now = Date.now(),
  maxEntries = 10_000,
): void {
  if (buckets.size <= maxEntries) return;
  for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
  // Still oversized: drop oldest-inserted entries (Map preserves order).
  while (buckets.size > maxEntries) {
    const first = buckets.keys().next().value;
    if (first === undefined) break;
    buckets.delete(first);
  }
}
