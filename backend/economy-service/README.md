# GV Economy Service

> **Single-backend merge — standalone Worker deprecated.** GameVerse now has
> one backend: the `gameverse-api` Worker (`backend/api-worker`) serves every
> economy route itself by importing `handleEconomyRequest` from
> `src/index.ts` here (same D1 binding, same session auth). Do **not** deploy
> the standalone `gameverse-economy` Worker anymore; this package is kept as
> a library (its default export still works standalone for local testing).
> Website and Android app point their economy base URL at `gameverse-api`.
> If a payment provider is ever configured, its webhook secret
> (`PAYMENT_WEBHOOK_SECRET`) goes on `gameverse-api`.

Backend for the two-currency economy: **GV Coin** (global, platform-only)
and per-game **G Coin** (developer sets the exchange rate, G per 1 GV).

## Implemented and tested

- GV wallets with immutable ledger; per-game G wallets (never interchangeable,
  no G→GV conversion, no cross-game use).
- Developer economy settings: enable/disable G Coin and direct GV purchases,
  exchange rate validation (integer 1–100000), rate history, optional
  pending-approval mode (old rate stays active), G packages
  (`G received = gv_cost × rate + bonus`, server-computed only).
- GV→G conversion: ownership/settings/package/limit/balance checks,
  idempotency, atomic debit+credit+both ledgers+order+revenue in one store
  transaction, per-wallet mutex against concurrent double-spend, frozen
  wallet rejection, rollback on mid-operation failure.
- Direct GV shop purchases: approved+active items only, server-side price,
  per-player purchase limits.
- Revenue attribution exactly once at GV spend; spending G later creates no
  revenue. Gross from admin-configured funding allocation
  (`eligibleValueMinorPerGv`), fees/refunds/chargebacks as separate ledger
  lines, platform fee default **0%** (100% of eligible net proceeds to the
  developer) unless explicitly configured and disclosed.
- Earnings views (pending/available/withdrawn, by game), payout requests
  (verified account, minimum, fund reservation, idempotent) with
  pending→under_review→approved→processing→paid/rejected/reversed flow and
  admin-only decisions.
- Admin adjustments (admin + documented reason + immutable ledger), wallet
  freeze/unfreeze, velocity/large-amount fraud flags, ledger reconciliation.
- Payment abstraction: admin-configured GV packages, provider interface,
  HMAC webhook verification, idempotent event processing, credit only after
  verified paid event, refund/chargeback clawback with debt flag + freeze.
- Worker API routes for player/developer/admin economy with D1 session auth.

## Honest pending items

- **No live payment provider.** `TestProvider` is for tests only; production
  returns `payments_not_configured` until the owner approves and configures
  a real provider (country availability, KYC/tax, fees must be verified).
- **No live payouts.** Payout state machine and reservation are implemented;
  actual money movement needs a verified payout provider and identity checks.
- Not deployed: D1 id is a placeholder; needs Cloudflare resources and
  migration `0003_economy.sql` applied.
- D1 adapter buffers writes into one atomic batch; cross-isolate wallet
  concurrency should move to a per-wallet Durable Object before real-money
  launch. In-isolate mutex + idempotency + balance checks are in place.
- Tax handling, refund windows/release policy, and fraud review operations
  are policy decisions for the owner, not yet configured.
