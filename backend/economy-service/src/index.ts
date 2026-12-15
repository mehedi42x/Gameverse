/**
 * GV Economy API — library module of the single GameVerse backend.
 *
 * Single-backend merge: the `gameverse-api` Worker (backend/api-worker)
 * imports `handleEconomyRequest` and serves every economy route itself
 * (same D1 binding, same session auth). The standalone `gameverse-economy`
 * Worker is deprecated — do not deploy it; the default export below is kept
 * only so this package still works standalone for local testing.
 *
 * Auth: Bearer session token verified against D1 sessions (hashed), same
 * as api-worker. Identity/role always from the DB, never the client.
 * Real-money payments stay disabled until an admin configures a provider
 * (PAYMENT_PROVIDER + secrets via `wrangler secret put`).
 */
import { EconomyError, EconomyService, type Actor } from "./economy.ts";
import { PaymentService } from "./payments.ts";
import { D1EconomyStore } from "./d1-store.ts";
import { hashToken } from "../../api-worker/src/auth.ts";

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGIN?: string;
  PAYMENT_WEBHOOK_SECRET?: string;
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json" },
});
const fail = (status: number, error: string, code = "error") =>
  json({ ok: false, error, code }, status);

// Simple per-isolate rate limit hook (production: Cloudflare rate limiting).
const hits = new Map<string, number[]>();
function rateLimited(key: string, limit = 60, windowMs = 60_000): boolean {
  const nowMs = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => nowMs - t < windowMs);
  list.push(nowMs);
  hits.set(key, list);
  return list.length > limit;
}

async function actorFromRequest(req: Request, env: Env): Promise<Actor | null> {
  const auth = req.headers.get("authorization");
  const cookie = /(?:^|;\s*)gv_session=([^;]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : cookie;
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.is_admin, u.developer_enabled, u.suspended_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
  ).bind(await hashToken(token)).first<{
    id: string; is_admin: number; developer_enabled: number; suspended_at: string | null;
  }>();
  if (!row || row.suspended_at) return null;
  const role = row.is_admin === 1 ? "admin"
    : row.developer_enabled === 1 ? "developer" : "player";
  return { userId: row.id, role };
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const v = await req.json();
    return typeof v === "object" && v !== null ? v as Record<string, unknown> : {};
  } catch { return {}; }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const allowed = new Set([env.ALLOWED_ORIGIN ?? "*", "https://localhost", "capacitor://localhost", "http://localhost"]);
    const reqOrigin = req.headers.get("origin") ?? "";
    const cors: Record<string,string> = {
      "access-control-allow-origin": allowed.has(reqOrigin) ? reqOrigin : (env.ALLOWED_ORIGIN ?? "*"),
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type, authorization",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      vary: "origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const res = await handleEconomyRequest(req, env);
    for (const [k,v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },
};

/**
 * Economy route handler, mounted by the single-backend `gameverse-api`
 * Worker (backend/api-worker) for every economy path. The caller owns CORS
 * (api-worker's reply() wraps this response) and must pass the request
 * through unconsumed — this handler reads the body itself. Auth is verified
 * here against the shared D1 `sessions` table, exactly as standalone.
 */
export async function handleEconomyRequest(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const store = new D1EconomyStore(env.DB);
    const economy = new EconomyService(store);
    // No live provider wired: purchase orders/webhooks return not-configured.
    const payments = new PaymentService(store, economy, null);

    try {
      if (path === "/api/economy/health") return json({ ok: true, service: "gv-economy" });

      if (path === "/api/economy/payment-webhook" && req.method === "POST") {
        const raw = await req.text();
        const sig = req.headers.get("x-payment-signature") ?? "";
        return json({ ok: true, result: await payments.handleWebhook(raw, sig) });
      }

      const actor = await actorFromRequest(req, env);
      if (!actor) return fail(401, "Not signed in", "unauthorized");
      if (rateLimited(`${actor.userId}:${path}`)) return fail(429, "Too many requests", "rate_limited");
      const b = req.method === "GET" ? {} : await body(req);
      const idem = String(b.idempotencyKey ?? req.headers.get("idempotency-key") ?? "");

      // Player wallet
      if (path === "/api/economy/gv-wallet" && req.method === "GET") {
        return json({ ok: true, wallet: await economy.getOrCreateGvWallet(actor.userId) });
      }
      if (path === "/api/economy/gv-transactions" && req.method === "GET") {
        return json({ ok: true, transactions: await economy.gvTransactions(actor.userId) });
      }
      if (path === "/api/economy/gv-packages" && req.method === "GET") {
        return json({ ok: true, packages: await payments.listPackages() });
      }
      if (path === "/api/economy/gv-purchase-order" && req.method === "POST") {
        return json({ ok: true, order: await payments.createOrder(actor, String(b.packageId), idem) }, 201);
      }

      // Game currency + shop: /api/games/:gameId/...
      const gameMatch = /^\/api\/games\/([^/]+)\/(economy|wallet|coin-packages|coin-purchase|shop|shop\/purchase|transactions)$/
        .exec(path);
      if (gameMatch) {
        const [, gameId, sub] = gameMatch;
        if (sub === "economy" && req.method === "GET") {
          const settings = await economy.getSettings(gameId);
          return json({ ok: true, settings, packages: await economy.listCoinPackages(gameId) });
        }
        if (sub === "wallet" && req.method === "GET") {
          return json({ ok: true, wallet: await economy.gameWallet(actor.userId, gameId) });
        }
        if (sub === "coin-packages" && req.method === "GET") {
          return json({ ok: true, packages: await economy.listCoinPackages(gameId) });
        }
        if (sub === "coin-purchase" && req.method === "POST") {
          // Only packageId is accepted; rate/price always come from the server.
          return json({ ok: true, order: await economy.convertGvToG(actor, gameId, String(b.packageId), idem) }, 201);
        }
        if (sub === "shop" && req.method === "GET") {
          return json({ ok: true, items: await economy.listShopItems(gameId) });
        }
        if (sub === "shop/purchase" && req.method === "POST") {
          return json({ ok: true, order: await economy.purchaseWithGv(actor, gameId, String(b.itemId), idem) }, 201);
        }
        if (sub === "transactions" && req.method === "GET") {
          const rows = await store.read((tx) =>
            tx.find("game_coin_ledger", { user_id: actor.userId, game_id: gameId }));
          return json({ ok: true, transactions: rows });
        }
      }

      // Developer economy
      if (path === "/api/developer/earnings" && req.method === "GET") {
        return json({ ok: true, earnings: await economy.earningsView(actor, actor.userId) });
      }
      if (path === "/api/developer/payouts" && req.method === "GET") {
        return json({ ok: true, payouts: await economy.listPayouts(actor, actor.userId) });
      }
      if (path === "/api/developer/payouts/request" && req.method === "POST") {
        return json({ ok: true, payout: await economy.requestPayout(
          actor, String(b.payoutAccountId), Number(b.amountMinor), idem) }, 201);
      }
      if (path === "/api/developer/payout-accounts" && req.method === "GET") {
        return json({ ok: true, accounts: await economy.listPayoutAccounts(actor) });
      }
      if (path === "/api/developer/payout-accounts" && req.method === "POST") {
        // New accounts start unverified; verification is a staff/provider step.
        return json({ ok: true, account: await economy.addPayoutAccount(
          actor, String(b.method ?? ""), String(b.accountReference ?? ""), false) }, 201);
      }
      const devGame = /^\/api\/developer\/games\/([^/]+)\/economy\/(settings|exchange-rate|packages|history|shop-items)$/
        .exec(path);
      if (devGame) {
        const [, gameId, sub] = devGame;
        if (sub === "settings" && req.method === "PUT") {
          return json({ ok: true, settings: await economy.updateSettings(actor, gameId, b as never) });
        }
        if (sub === "exchange-rate" && req.method === "POST") {
          return json({ ok: true, history: await economy.setExchangeRate(
            actor, gameId, Number(b.exchangeRate), String(b.reason ?? "")) }, 201);
        }
        if (sub === "packages" && req.method === "POST") {
          return json({ ok: true, package: await economy.createCoinPackage(
            actor, gameId, Number(b.gvCost), Number(b.bonusG ?? 0)) }, 201);
        }
        if (sub === "shop-items" && req.method === "GET") {
          return json({ ok: true, items: await economy.listOwnShopItems(actor, gameId) });
        }
        if (sub === "shop-items" && req.method === "POST") {
          return json({ ok: true, item: await economy.createShopItem(actor, gameId, {
            name: String(b.name ?? ""), description: String(b.description ?? ""),
            priceCurrency: b.priceCurrency as "GV" | "G",
            priceAmount: Number(b.priceAmount),
            purchaseLimit: b.purchaseLimit == null ? null : Number(b.purchaseLimit),
          }) }, 201);
        }
        if (sub === "history" && req.method === "GET") {
          return json({ ok: true, history: await economy.exchangeRateHistory(gameId) });
        }
      }

      // Admin economy
      if (path === "/api/admin/economy/overview" && req.method === "GET") {
        return json({ ok: true, overview: await economy.adminOverview(actor) });
      }
      if (path === "/api/admin/economy/gv-packages" && req.method === "POST") {
        return json({ ok: true, package: await payments.configurePackage(actor, b as never) }, 201);
      }
      if (path === "/api/admin/economy/adjust" && req.method === "POST") {
        return json({ ok: true, result: await economy.adminAdjustGv(
          actor, String(b.userId), Number(b.delta), String(b.reason ?? ""), idem) });
      }
      const payoutDecision = /^\/api\/admin\/economy\/payouts\/([^/]+)\/transition$/.exec(path);
      if (payoutDecision && req.method === "POST") {
        return json({ ok: true, payout: await economy.transitionPayout(
          actor, payoutDecision[1], String(b.status), String(b.reason ?? "")) });
      }

      return fail(404, "Not found", "not_found");
    } catch (e) {
      if (e instanceof EconomyError) {
        const status = e.code === "forbidden" ? 403
          : e.code.endsWith("_not_found") || e.code === "item_unavailable" ? 404
          : e.code === "payments_not_configured" ? 503
          : e.code === "insufficient_balance" || e.code === "insufficient_available" ? 402
          : 400;
        return fail(status, e.message, e.code);
      }
      console.error(e);
      return fail(500, "Internal error");
    }
}
