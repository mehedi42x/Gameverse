/**
 * Monetization gate — DISABLED by default, fail-closed.
 *
 * Owner rule: real-money purchases and live payouts stay disabled
 * until Mehedi explicitly approves AND a verified payment provider
 * exists. This module is the single gate every monetization action
 * (checkout, purchase credit, payout, subscription, refund-to-money)
 * must pass. It opens only when ALL of these hold:
 *   1. MONETIZATION_ENABLED === "true"        (explicit opt-in flag)
 *   2. MONETIZATION_OWNER_APPROVED === "true" (owner approval recorded)
 *   3. a non-empty, non-test provider name is configured
 *      (PAYMENT_PROVIDER), and it is not a test/fake provider.
 * Any missing piece => disabled with a machine-readable reason, and
 * assertMonetizationEnabled() throws a 503-shaped error. In-game
 * GV Coin / G Coin economy (no real money) is NOT gated by this.
 *
 * Current production wiring: economy-service constructs
 * PaymentService with a null provider, so purchase orders/webhooks
 * already fail as not-configured; this gate makes that policy
 * explicit, testable, and impossible to bypass by setting one flag.
 */
export interface MonetizationEnv {
  MONETIZATION_ENABLED?: string;
  MONETIZATION_OWNER_APPROVED?: string;
  PAYMENT_PROVIDER?: string;
}

export type MonetizationStatus =
  | { enabled: true; provider: string }
  | {
      enabled: false;
      reason:
        | "disabled_by_default"
        | "owner_approval_missing"
        | "provider_not_configured"
        | "test_provider_forbidden";
    };

const TEST_PROVIDERS = new Set(["test", "test-provider", "fake", "mock", "none"]);

export function monetizationStatus(
  env: MonetizationEnv = {},
): MonetizationStatus {
  if (env.MONETIZATION_ENABLED !== "true") {
    return { enabled: false, reason: "disabled_by_default" };
  }
  if (env.MONETIZATION_OWNER_APPROVED !== "true") {
    return { enabled: false, reason: "owner_approval_missing" };
  }
  const provider = (env.PAYMENT_PROVIDER ?? "").trim().toLowerCase();
  if (!provider) return { enabled: false, reason: "provider_not_configured" };
  if (TEST_PROVIDERS.has(provider)) {
    return { enabled: false, reason: "test_provider_forbidden" };
  }
  return { enabled: true, provider };
}

export class MonetizationDisabledError extends Error {
  status = 503;
  code = "monetization_disabled";
  reason: string;
  constructor(reason: string) {
    super(
      "Real-money purchases and payouts are disabled. " +
        "They require explicit owner approval and a verified provider.",
    );
    this.reason = reason;
  }
}

/** Throw unless monetization is fully enabled. Returns provider name. */
export function assertMonetizationEnabled(env: MonetizationEnv = {}): string {
  const s = monetizationStatus(env);
  if (!s.enabled) throw new MonetizationDisabledError(s.reason);
  return s.provider;
}

/** Public status shape (safe to expose; leaks no config values). */
export function publicMonetizationStatus(env: MonetizationEnv = {}) {
  const s = monetizationStatus(env);
  return s.enabled
    ? { enabled: true, provider: s.provider }
    : { enabled: false, reason: s.reason };
}
