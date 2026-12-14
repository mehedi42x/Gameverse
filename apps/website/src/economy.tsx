/**
 * GV Economy website panels.
 *
 * Props-driven only: every number shown comes from the backend through the
 * parent. There is no sample/fake data in this file — empty inputs render
 * honest empty states. All coin amounts are integers; real-money amounts
 * are integer minor units (cents/paisa) formatted for display.
 *
 * Not wired into App.tsx yet: the parent page must fetch the economy API
 * (same account/wallet as the Android app) and pass data + callbacks in.
 */
import { useId, useState } from "react";

// ---------------------------------------------------------------------------
// Types matching backend shapes (database/migrations/0003_economy.sql)
// ---------------------------------------------------------------------------

export interface GvCoinPackage {
  id: string;
  name: string;
  gvAmount: number;
  bonusAmount: number;
  priceMinor: number;
  currency: string;
  active: boolean;
}

export interface GvTransaction {
  id: string;
  kind: string;
  /** Signed integer delta. */
  amount: number;
  balanceAfter: number;
  createdAt: string;
}

export interface GameCoinPackage {
  id: string;
  gvCost: number;
  bonusG: number;
  active: boolean;
}

export interface ExchangeRateHistoryEntry {
  id: string;
  previousRate: number | null;
  newRate: number;
  status: "active" | "pending_approval" | "rejected";
  reason: string;
  effectiveAt: string;
}

export interface DeveloperEarnings {
  pendingMinor: number;
  availableMinor: number;
  withdrawnMinor: number;
  grossMinor: number;
  feesMinor: number;
  refundsMinor: number;
  chargebacksMinor: number;
  netMinor: number;
  currency: string;
}

export interface AdminEconomyData {
  gvIssued: number;
  gvPurchased: number;
  gvSpent: number;
  /** Unspent GV Coin liability. */
  gvOutstanding: number;
  gvToGConversions: number;
  directGvPurchases: number;
  developerRevenueMinor: number;
  refundsMinor: number;
  chargebacksMinor: number;
  outstandingPayoutsMinor: number;
  currency: string;
}

// ---------------------------------------------------------------------------
// Integer formatting helpers (never floats for money math)
// ---------------------------------------------------------------------------

const intFormat = new Intl.NumberFormat("en-US");

export function formatInt(value: number): string {
  return intFormat.format(Math.trunc(value));
}

/** Format integer minor units (e.g. 499 USD cents) as a money string. */
export function formatMinorMoney(minor: number, currency: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minor));
  const major = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  return `${sign}${currency} ${formatInt(major)}.${rest}`;
}

// ---------------------------------------------------------------------------
// Player GV Coin wallet
// ---------------------------------------------------------------------------

export function GvWalletPanel(props: {
  balance: number;
  frozen?: boolean;
  packages: GvCoinPackage[];
  transactions: GvTransaction[];
  onPurchasePackage?: (packageId: string) => void;
}) {
  const headingId = useId();
  const activePackages = props.packages.filter((p) => p.active);
  return (
    <section className="page" aria-labelledby={headingId}>
      <h2 id={headingId}>GV Coin Wallet</h2>
      <p>
        Balance: <strong>{formatInt(props.balance)} GV</strong>
        {props.frozen ? " (wallet frozen — contact support)" : ""}
      </p>

      <h3>Purchase GV Coin</h3>
      {activePackages.length === 0 ? (
        <p className="muted">No GV Coin packages are available right now.</p>
      ) : (
        <div className="grid">
          {activePackages.map((pkg) => (
            <article className="card" key={pkg.id}>
              <h4>{pkg.name}</h4>
              <p>
                {formatInt(pkg.gvAmount)} GV
                {pkg.bonusAmount > 0 ? ` + ${formatInt(pkg.bonusAmount)} bonus GV` : ""}
              </p>
              <p className="muted">{formatMinorMoney(pkg.priceMinor, pkg.currency)}</p>
              <button
                className="btn"
                type="button"
                disabled={!props.onPurchasePackage || props.frozen}
                onClick={() => props.onPurchasePackage?.(pkg.id)}
              >
                Buy {pkg.name}
              </button>
            </article>
          ))}
        </div>
      )}

      <h3>Transaction history</h3>
      {props.transactions.length === 0 ? (
        <p className="muted">No GV Coin transactions yet.</p>
      ) : (
        <ul>
          {props.transactions.map((tx) => (
            <li key={tx.id}>
              {new Date(tx.createdAt).toLocaleString()} — {tx.kind}:{" "}
              {tx.amount >= 0 ? "+" : ""}
              {formatInt(tx.amount)} GV (balance {formatInt(tx.balanceAfter)} GV)
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Per-game G Coin panel with purchase confirmation summary
// ---------------------------------------------------------------------------

export function GameEconomyPanel(props: {
  gameName: string;
  coinName: string;
  /** G Coin received per 1 GV Coin, set by the developer, served by backend. */
  exchangeRate: number;
  gvBalance: number;
  gameBalance: number;
  packages: GameCoinPackage[];
  selectedPackageId?: string;
  onSelectPackage?: (packageId: string) => void;
  onConfirmPurchase?: (packageId: string) => void;
}) {
  const headingId = useId();
  const activePackages = props.packages.filter((p) => p.active);
  const selected = activePackages.find((p) => p.id === props.selectedPackageId);
  const gReceived = selected
    ? selected.gvCost * props.exchangeRate + selected.bonusG
    : 0;

  return (
    <section className="page" aria-labelledby={headingId}>
      <h2 id={headingId}>{props.gameName} — {props.coinName}</h2>
      <p>
        Your balance: <strong>{formatInt(props.gameBalance)} {props.coinName}</strong>
        {" · "}GV Coin: <strong>{formatInt(props.gvBalance)} GV</strong>
      </p>
      <p>
        Current exchange rate:{" "}
        <strong>1 GV = {formatInt(props.exchangeRate)} {props.coinName}</strong>
      </p>

      {activePackages.length === 0 ? (
        <p className="muted">This game has no {props.coinName} packages available.</p>
      ) : (
        <div className="grid" role="group" aria-label={`${props.coinName} packages`}>
          {activePackages.map((pkg) => {
            const received = pkg.gvCost * props.exchangeRate + pkg.bonusG;
            return (
              <article className="card" key={pkg.id}>
                <p>
                  {formatInt(pkg.gvCost)} GV → {formatInt(received)} {props.coinName}
                  {pkg.bonusG > 0 ? ` (includes ${formatInt(pkg.bonusG)} bonus)` : ""}
                </p>
                <button
                  className="btn ghost"
                  type="button"
                  aria-pressed={props.selectedPackageId === pkg.id}
                  disabled={!props.onSelectPackage}
                  onClick={() => props.onSelectPackage?.(pkg.id)}
                >
                  Select {formatInt(pkg.gvCost)} GV package
                </button>
              </article>
            );
          })}
        </div>
      )}

      {selected && (
        <div className="card" role="group" aria-label="Purchase confirmation">
          <h3>Confirm purchase</h3>
          <dl>
            <dt>Game</dt><dd>{props.gameName}</dd>
            <dt>Exchange rate</dt>
            <dd>1 GV = {formatInt(props.exchangeRate)} {props.coinName}</dd>
            <dt>GV Coin cost</dt><dd>{formatInt(selected.gvCost)} GV</dd>
            <dt>{props.coinName} received</dt><dd>{formatInt(gReceived)}</dd>
            <dt>Remaining GV balance</dt>
            <dd>{formatInt(props.gvBalance - selected.gvCost)} GV</dd>
          </dl>
          {props.gvBalance < selected.gvCost && (
            <p className="error">Insufficient GV Coin balance for this package.</p>
          )}
          <button
            className="btn"
            type="button"
            disabled={!props.onConfirmPurchase || props.gvBalance < selected.gvCost}
            onClick={() => props.onConfirmPurchase?.(selected.id)}
          >
            Confirm: spend {formatInt(selected.gvCost)} GV
          </button>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Developer economy settings
// ---------------------------------------------------------------------------

export const MIN_EXCHANGE_RATE = 1;
export const MAX_EXCHANGE_RATE = 100000;

export function validateExchangeRateInput(value: string): string | null {
  if (!/^\d+$/.test(value.trim())) {
    return "Exchange rate must be a whole number of G Coins per 1 GV Coin.";
  }
  const rate = Number(value);
  if (rate < MIN_EXCHANGE_RATE || rate > MAX_EXCHANGE_RATE) {
    return `Exchange rate must be between ${MIN_EXCHANGE_RATE} and ${formatInt(MAX_EXCHANGE_RATE)}.`;
  }
  return null;
}

export function DeveloperEconomySettings(props: {
  gameName: string;
  coinName: string;
  gCoinEnabled: boolean;
  directGvPurchasesEnabled: boolean;
  exchangeRate: number;
  minPurchaseGv: number;
  maxPurchaseGv: number;
  packages: GameCoinPackage[];
  rateHistory: ExchangeRateHistoryEntry[];
  onSaveSettings?: (settings: {
    gCoinEnabled: boolean;
    directGvPurchasesEnabled: boolean;
    exchangeRate: number;
  }) => void;
}) {
  const headingId = useId();
  const rateInputId = useId();
  const [gCoinEnabled, setGCoinEnabled] = useState(props.gCoinEnabled);
  const [directGv, setDirectGv] = useState(props.directGvPurchasesEnabled);
  const [rateInput, setRateInput] = useState(String(props.exchangeRate));
  const rateError = validateExchangeRateInput(rateInput);

  return (
    <section className="page" aria-labelledby={headingId}>
      <h2 id={headingId}>Economy Settings — {props.gameName}</h2>
      <p className="muted">
        You control how many {props.coinName} players receive per 1 GV Coin.
        Rate changes only affect future purchases; existing balances and past
        transactions never change. Developers cannot create or modify GV Coin.
      </p>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!rateError) {
            props.onSaveSettings?.({
              gCoinEnabled,
              directGvPurchasesEnabled: directGv,
              exchangeRate: Number(rateInput),
            });
          }
        }}
      >
        <label>
          <input
            type="checkbox"
            checked={gCoinEnabled}
            onChange={(e) => setGCoinEnabled(e.target.checked)}
          />{" "}
          Enable {props.coinName} purchases with GV Coin
        </label>
        <label>
          <input
            type="checkbox"
            checked={directGv}
            onChange={(e) => setDirectGv(e.target.checked)}
          />{" "}
          Enable direct GV Coin purchases in the game shop
        </label>
        <label htmlFor={rateInputId}>
          Exchange rate ({props.coinName} per 1 GV Coin)
        </label>
        <input
          id={rateInputId}
          inputMode="numeric"
          value={rateInput}
          aria-invalid={rateError !== null}
          onChange={(e) => setRateInput(e.target.value)}
        />
        {rateError
          ? <p className="error" role="alert">{rateError}</p>
          : (
            <p className="muted">
              Preview: 1 GV = {formatInt(Number(rateInput))} {props.coinName},
              10 GV = {formatInt(Number(rateInput) * 10)} {props.coinName}.
              Purchase limits: {formatInt(props.minPurchaseGv)}–
              {formatInt(props.maxPurchaseGv)} GV.
            </p>
          )}
        <button className="btn" type="submit" disabled={rateError !== null || !props.onSaveSettings}>
          Save economy settings
        </button>
      </form>

      <h3>{props.coinName} packages</h3>
      {props.packages.length === 0 ? (
        <p className="muted">No packages yet. Packages use your exchange rate above.</p>
      ) : (
        <ul>
          {props.packages.map((pkg) => (
            <li key={pkg.id}>
              {formatInt(pkg.gvCost)} GV →{" "}
              {formatInt(pkg.gvCost * props.exchangeRate + pkg.bonusG)} {props.coinName}
              {pkg.active ? "" : " (inactive)"}
            </li>
          ))}
        </ul>
      )}

      <h3>Exchange rate history</h3>
      {props.rateHistory.length === 0 ? (
        <p className="muted">No rate changes recorded yet.</p>
      ) : (
        <ul>
          {props.rateHistory.map((entry) => (
            <li key={entry.id}>
              {new Date(entry.effectiveAt).toLocaleString()}:{" "}
              {entry.previousRate === null ? "—" : formatInt(entry.previousRate)}
              {" → "}{formatInt(entry.newRate)} ({entry.status})
              {entry.reason ? ` — ${entry.reason}` : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Developer earnings
// ---------------------------------------------------------------------------

export function DeveloperEarningsPanel(props: { earnings: DeveloperEarnings | null }) {
  const headingId = useId();
  const e = props.earnings;
  return (
    <section className="page" aria-labelledby={headingId}>
      <h2 id={headingId}>Developer Earnings</h2>
      {!e ? (
        <p className="muted">No earnings data yet. Earnings appear after your first eligible sale.</p>
      ) : (
        <>
          <div className="grid">
            <article className="card"><h3>Pending</h3><p>{formatMinorMoney(e.pendingMinor, e.currency)}</p></article>
            <article className="card"><h3>Available</h3><p>{formatMinorMoney(e.availableMinor, e.currency)}</p></article>
            <article className="card"><h3>Withdrawn</h3><p>{formatMinorMoney(e.withdrawnMinor, e.currency)}</p></article>
            <article className="card"><h3>Net earnings</h3><p>{formatMinorMoney(e.netMinor, e.currency)}</p></article>
          </div>
          <dl>
            <dt>Gross sales</dt><dd>{formatMinorMoney(e.grossMinor, e.currency)}</dd>
            <dt>Processing fees</dt><dd>{formatMinorMoney(e.feesMinor, e.currency)}</dd>
            <dt>Refunds</dt><dd>{formatMinorMoney(e.refundsMinor, e.currency)}</dd>
            <dt>Chargebacks</dt><dd>{formatMinorMoney(e.chargebacksMinor, e.currency)}</dd>
          </dl>
          <p className="muted">
            Revenue is attributed once, when GV Coin is spent in your game.
            Spending G Coin inside the game does not create new revenue.
          </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Admin economy overview (data-driven; parent supplies audited figures)
// ---------------------------------------------------------------------------

export function AdminEconomyOverview(props: { data: AdminEconomyData | null }) {
  const headingId = useId();
  const d = props.data;
  return (
    <section className="page" aria-labelledby={headingId}>
      <h2 id={headingId}>Admin — Economy Overview</h2>
      {!d ? (
        <p className="muted">
          No economy data loaded. Figures here must come from the audited
          ledger via the admin API; nothing is estimated in the browser.
        </p>
      ) : (
        <dl>
          <dt>GV Coin issued</dt><dd>{formatInt(d.gvIssued)} GV</dd>
          <dt>GV Coin purchased</dt><dd>{formatInt(d.gvPurchased)} GV</dd>
          <dt>GV Coin spent</dt><dd>{formatInt(d.gvSpent)} GV</dd>
          <dt>Unspent GV liability</dt><dd>{formatInt(d.gvOutstanding)} GV</dd>
          <dt>GV → G conversions</dt><dd>{formatInt(d.gvToGConversions)}</dd>
          <dt>Direct GV purchases</dt><dd>{formatInt(d.directGvPurchases)}</dd>
          <dt>Developer revenue</dt><dd>{formatMinorMoney(d.developerRevenueMinor, d.currency)}</dd>
          <dt>Refunds</dt><dd>{formatMinorMoney(d.refundsMinor, d.currency)}</dd>
          <dt>Chargebacks</dt><dd>{formatMinorMoney(d.chargebacksMinor, d.currency)}</dd>
          <dt>Outstanding payouts</dt><dd>{formatMinorMoney(d.outstandingPayoutsMinor, d.currency)}</dd>
        </dl>
      )}
    </section>
  );
}
