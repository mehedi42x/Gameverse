/**
 * Provider-independent GV Coin payments.
 *
 * No live provider is configured in this codebase. GV is credited ONLY
 * after a signature-verified provider webhook says the order was paid —
 * never from a client success message. No raw card data is ever handled.
 */
import { EconomyError, type Actor, type EconomyService, type EconomyStore, type Row } from "./economy.ts";

export interface PaymentEvent {
  providerEventId: string;
  type: "paid" | "failed" | "refunded" | "chargeback";
  providerOrderId: string;
  amountMinor: number;
  currency: string;
}

export interface PaymentProvider {
  name: string;
  createSession(order: Row): Promise<{ providerOrderId: string; checkoutUrl: string }>;
  verifyWebhookSignature(rawBody: string, signature: string): Promise<boolean>;
  parseEvent(rawBody: string): PaymentEvent;
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyHmacSignature(secret: string, rawBody: string,
  signature: string): Promise<boolean> {
  const expected = await hmacHex(secret, rawBody);
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

/**
 * TEST-ONLY provider. Simulates sessions/webhooks for automated tests.
 * It must never be wired as the production provider.
 */
export class TestProvider implements PaymentProvider {
  name = "test-provider";
  private secret: string;
  constructor(secret: string) { this.secret = secret; }
  async createSession(order: Row): Promise<{ providerOrderId: string; checkoutUrl: string }> {
    return {
      providerOrderId: `test_${order.id}`,
      checkoutUrl: `https://example.invalid/test-checkout/${order.id}`,
    };
  }
  verifyWebhookSignature(rawBody: string, signature: string): Promise<boolean> {
    return verifyHmacSignature(this.secret, rawBody, signature);
  }
  parseEvent(rawBody: string): PaymentEvent {
    const v = JSON.parse(rawBody) as PaymentEvent;
    if (!v.providerEventId || !v.providerOrderId || !v.type) {
      throw new EconomyError("invalid_event", "Malformed payment event");
    }
    return v;
  }
  /** Test helper: sign a webhook body the way the provider would. */
  sign(rawBody: string): Promise<string> {
    return hmacHex(this.secret, rawBody);
  }
}

const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();

export class PaymentService {
  private store: EconomyStore;
  private economy: EconomyService;
  private provider: PaymentProvider | null;
  constructor(store: EconomyStore, economy: EconomyService, provider: PaymentProvider | null) {
    this.store = store;
    this.economy = economy;
    this.provider = provider;
  }

  private requireProvider(): PaymentProvider {
    if (!this.provider) {
      throw new EconomyError("payments_not_configured",
        "Real-money payments are not configured. An admin must configure and approve a provider first.");
    }
    return this.provider;
  }

  /** Admin-only: configure an official GV Coin package. Prices are admin-set. */
  async configurePackage(actor: Actor, input: {
    name: string; gvAmount: number; bonusAmount?: number;
    priceMinor: number; currency: string; active: boolean;
  }): Promise<Row> {
    if (actor.role !== "admin") throw new EconomyError("forbidden", "Only admins configure GV packages");
    for (const [k, v] of [["gvAmount", input.gvAmount], ["priceMinor", input.priceMinor]] as const) {
      if (!Number.isInteger(v) || v <= 0) throw new EconomyError("invalid_amount", `${k} must be a positive integer`);
    }
    if (!/^[A-Z]{3}$/.test(input.currency)) {
      throw new EconomyError("invalid_currency", "Currency must be an ISO 4217 code");
    }
    return this.store.transaction(async (tx) => {
      const pkg: Row = {
        id: id(), name: input.name, gv_amount: input.gvAmount,
        bonus_amount: input.bonusAmount ?? 0, price_minor: input.priceMinor,
        currency: input.currency, active: input.active ? 1 : 0, created_at: now(),
      };
      await tx.insert("gv_coin_packages", pkg);
      return pkg;
    });
  }

  async listPackages(): Promise<Row[]> {
    const rows = await this.store.read((tx) => tx.find("gv_coin_packages", {}));
    return rows.filter((r) => Number(r.active) === 1);
  }

  async createOrder(actor: Actor, packageId: string, idempotencyKey: string): Promise<Row> {
    const provider = this.requireProvider();
    const order = await this.store.transaction(async (tx) => {
      const existing = await tx.find("gv_payment_orders", { idempotency_key: idempotencyKey });
      if (existing.length > 0) {
        if (existing[0].user_id !== actor.userId) {
          throw new EconomyError("idempotency_conflict", "Idempotency key already used");
        }
        return existing[0];
      }
      const pkg = await tx.get("gv_coin_packages", { id: packageId });
      if (!pkg || Number(pkg.active) !== 1) {
        throw new EconomyError("package_not_found", "GV package not found or inactive");
      }
      const row: Row = {
        id: id(), user_id: actor.userId, package_id: packageId,
        provider: provider.name, provider_order_id: null,
        amount_minor: Number(pkg.price_minor), currency: String(pkg.currency),
        gv_amount: Number(pkg.gv_amount) + Number(pkg.bonus_amount),
        status: "created", idempotency_key: idempotencyKey,
        created_at: now(), paid_at: null,
      };
      await tx.insert("gv_payment_orders", row);
      return row;
    });
    if (order.provider_order_id) return order;
    const session = await provider.createSession(order);
    return this.store.transaction(async (tx) => {
      const next: Row = {
        ...order, provider_order_id: session.providerOrderId, status: "pending",
      };
      await tx.update("gv_payment_orders", { id: String(order.id) }, next);
      return { ...next, checkout_url: session.checkoutUrl };
    });
  }

  /**
   * Webhook entry point. Signature first, idempotent by provider event id,
   * credit only on verified "paid". Duplicate deliveries are no-ops.
   */
  async handleWebhook(rawBody: string, signature: string): Promise<Row> {
    const provider = this.requireProvider();
    const verified = await provider.verifyWebhookSignature(rawBody, signature);
    if (!verified) throw new EconomyError("invalid_signature", "Webhook signature verification failed");
    const event = provider.parseEvent(rawBody);

    return this.store.transaction(async (tx): Promise<Row> => {
      const seen = await tx.find("gv_payment_events",
        { provider: provider.name, provider_event_id: event.providerEventId });
      if (seen.length > 0) return { duplicate: 1, event_id: String(seen[0].id) };

      const orders = await tx.find("gv_payment_orders", { provider_order_id: event.providerOrderId });
      const order = orders[0] ?? null;
      const eventRow: Row = {
        id: id(), order_id: order ? String(order.id) : null,
        provider: provider.name, provider_event_id: event.providerEventId,
        event_type: event.type, signature_verified: 1,
        payload_json: rawBody, processed_at: now(), created_at: now(),
      };
      await tx.insert("gv_payment_events", eventRow);
      if (!order) return { duplicate: 0, matched: 0, event_id: String(eventRow.id) };

      if (event.type === "paid") {
        if (order.status === "paid") return { duplicate: 0, matched: 1, status: "paid" };
        if (event.amountMinor !== Number(order.amount_minor)
          || event.currency !== String(order.currency)) {
          throw new EconomyError("amount_mismatch", "Paid amount does not match the order");
        }
        await this.economy.creditGv(tx, String(order.user_id), Number(order.gv_amount),
          "purchase", "payment_order", String(order.id), `payment:${order.id}:credit`);
        await tx.update("gv_payment_orders", { id: String(order.id) },
          { status: "paid", paid_at: now() });
        return { duplicate: 0, matched: 1, status: "paid", gv_credited: Number(order.gv_amount) };
      }

      if (event.type === "failed") {
        await tx.update("gv_payment_orders", { id: String(order.id) }, { status: "failed" });
        return { duplicate: 0, matched: 1, status: "failed" };
      }

      if (event.type === "refunded" || event.type === "chargeback") {
        const clawback = await this.clawback(tx, order, event.type);
        if (event.type === "refunded") {
          await tx.insert("gv_refunds", {
            id: id(), order_id: String(order.id), amount_minor: event.amountMinor,
            gv_clawback: clawback.clawed, reason: "provider refund",
            status: "processed", created_at: now(),
          });
          await tx.update("gv_payment_orders", { id: String(order.id) }, { status: "refunded" });
        } else {
          await tx.insert("gv_chargebacks", {
            id: id(), order_id: String(order.id), amount_minor: event.amountMinor,
            reason: "provider chargeback", status: "open", created_at: now(),
          });
          await tx.update("gv_payment_orders", { id: String(order.id) }, { status: "chargeback" });
        }
        return { duplicate: 0, matched: 1, status: event.type, gv_clawed_back: clawback.clawed, debt: clawback.debt };
      }
      return { duplicate: 0, matched: 1, status: String(order.status) };
    });
  }

  /** Remove credited GV; if already spent, floor at 0 and flag the debt. */
  private async clawback(tx: Parameters<Parameters<EconomyStore["transaction"]>[0]>[0],
    order: Row, kind: "refunded" | "chargeback"): Promise<{ clawed: number; debt: number }> {
    const userId = String(order.user_id);
    const owed = Number(order.gv_amount);
    const wallet = await tx.get("gv_wallets", { user_id: userId });
    const balance = Number(wallet?.balance ?? 0);
    const clawed = Math.min(balance, owed);
    const debt = owed - clawed;
    if (wallet && clawed > 0) {
      const balanceAfter = balance - clawed;
      await tx.update("gv_wallets", { user_id: userId },
        { balance: balanceAfter, updated_at: now() });
      await tx.insert("gv_coin_ledger", {
        id: id(), user_id: userId, kind: kind === "refunded" ? "refund" : "chargeback",
        amount: -clawed, balance_after: balanceAfter,
        reference_type: "payment_order", reference_id: String(order.id),
        idempotency_key: `payment:${order.id}:${kind}`, created_at: now(),
      });
    }
    if (debt > 0) {
      await tx.insert("economy_fraud_flags", {
        id: id(), user_id: userId, game_id: null, flag_type: "clawback_debt",
        detail: `${kind} debt ${debt} GV on order ${order.id}`,
        status: "open", created_at: now(),
      });
      if (wallet) {
        await tx.update("gv_wallets", { user_id: userId }, { frozen: 1, updated_at: now() });
      }
    }
    return { clawed, debt };
  }
}
