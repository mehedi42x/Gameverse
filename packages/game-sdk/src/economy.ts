/**
 * GameVerse.Economy — the client API developer scripts may use for GV Coin
 * and per-game G Coin.
 *
 * Security model:
 * - Scripts only ever READ balances/rates/packages and receive purchase
 *   RESULTS. There is no mint, credit, debit or balance-setting method on
 *   this surface, and none can be added by a game.
 * - Scripts cannot choose prices or exchange rates: purchase methods accept
 *   only a package/item id and an idempotency key. Passing an object (e.g.
 *   `{ packageId, price: 1 }`) or extra arguments is rejected, and the
 *   request body sent to the backend contains only those two fields. The
 *   server fetches the real price/rate itself.
 * - Every purchase needs explicit player confirmation through a host
 *   callback owned by the platform (Android/website UI), never by the game
 *   script. If the player declines, no purchase request is sent at all.
 * - All amounts are integers. Server responses are validated (integer,
 *   non-negative balances; exchange rate within platform limits) before a
 *   script sees them, so a compromised/misbehaving endpoint cannot feed
 *   fractional or negative money into game logic.
 * - Transport is injected by the platform runtime and carries the player's
 *   authenticated session; scripts never see tokens or payment secrets.
 */
import { SdkValidationError } from "./index.ts";

export class EconomyApiError extends Error {
  readonly code = "economy-api";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "EconomyApiError";
    this.status = status;
  }
}

export class EconomyResponseError extends Error {
  readonly code = "economy-invalid-response";
  constructor(message: string) {
    super(`Invalid economy response from server: ${message}`);
    this.name = "EconomyResponseError";
  }
}

export interface EconomyTransportRequest {
  method: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
}
export interface EconomyTransportResponse {
  status: number;
  body: unknown;
}
/** Authenticated transport supplied by the platform runtime. */
export type EconomyTransport = (
  request: EconomyTransportRequest,
) => Promise<EconomyTransportResponse>;

export interface GvBalance { balance: number; frozen: boolean }
export interface GameBalance { gameId: string; balance: number; coinName: string }
export interface ExchangeRate { gameId: string; coinName: string; gPerGv: number }
export interface CoinPackage {
  id: string;
  gvCost: number;
  bonusG: number;
  /** Computed from the server rate at read time; server recomputes on purchase. */
  gReceived: number;
}
export interface ShopItem {
  id: string;
  name: string;
  description: string;
  priceCurrency: "GV" | "G";
  priceAmount: number;
}

/** What the platform confirmation UI shows the player before any charge. */
export interface PurchaseConfirmation {
  kind: "g-coin" | "shop-item";
  gameId: string;
  /** GV Coin that will be spent. */
  gvCost: number;
  /** G Coin that will be received (g-coin purchases only). */
  gReceived?: number;
  /** Exchange rate used for the preview; server rate at purchase time wins. */
  exchangeRate?: number;
  itemName?: string;
  gvBalanceBefore: number;
  gvBalanceAfter: number;
}

/** Host-owned player confirmation. Return false to cancel: nothing is sent. */
export type ConfirmPurchase = (
  summary: PurchaseConfirmation,
) => Promise<boolean>;

export type PurchaseResult =
  | {
      status: "completed";
      transactionId: string;
      gvSpent: number;
      gReceived: number | null;
      gvBalanceAfter: number;
      gameBalanceAfter: number | null;
    }
  | { status: "declined" };

export interface EconomyClientOptions {
  transport: EconomyTransport;
  confirmPurchase: ConfirmPurchase;
  /** The game this script instance runs in; required for purchases. */
  gameId?: string;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
export const MAX_EXCHANGE_RATE = 100000;

function requireId(value: unknown, label: string): string {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    throw new SdkValidationError(
      `${label} must be an id string (1-64 letters, numbers, _ or -). ` +
      `Scripts cannot pass prices, rates or amounts.`,
    );
  }
  return value;
}

function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !IDEMPOTENCY_RE.test(value)) {
    throw new SdkValidationError(
      "idempotencyKey must be 8-128 letters, numbers, _ or - (use a UUID)",
    );
  }
  return value;
}

function rejectExtraArgs(rest: unknown[], method: string): void {
  if (rest.length > 0) {
    throw new SdkValidationError(
      `${method} does not accept extra arguments; scripts cannot set prices, ` +
      `exchange rates or amounts — the server decides those.`,
    );
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new EconomyResponseError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function intField(obj: Record<string, unknown>, key: string, min = 0): number {
  const v = obj[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) {
    throw new EconomyResponseError(`${key} must be an integer >= ${min}`);
  }
  return v;
}

function stringField(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (typeof v !== "string" || v.length === 0) {
    throw new EconomyResponseError(`${key} must be a non-empty string`);
  }
  return v;
}

export class EconomyClient {
  private readonly transport: EconomyTransport;
  private readonly confirmPurchase: ConfirmPurchase;
  private readonly boundGameId: string | null;

  constructor(options: EconomyClientOptions) {
    if (typeof options?.transport !== "function") {
      throw new SdkValidationError("EconomyClient requires a transport");
    }
    if (typeof options?.confirmPurchase !== "function") {
      throw new SdkValidationError(
        "EconomyClient requires a host confirmPurchase callback; " +
        "purchases without player confirmation are not possible",
      );
    }
    this.transport = options.transport;
    this.confirmPurchase = options.confirmPurchase;
    this.boundGameId = options.gameId !== undefined
      ? requireId(options.gameId, "gameId")
      : null;
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await this.transport({ method, path, body });
    const data = asRecord(res.body, "response body");
    if (res.status < 200 || res.status >= 300 || data.ok === false) {
      const message = typeof data.error === "string"
        ? data.error
        : `Economy request failed (${res.status})`;
      throw new EconomyApiError(res.status, message);
    }
    return data;
  }

  async getGVBalance(...rest: unknown[]): Promise<GvBalance> {
    rejectExtraArgs(rest, "getGVBalance");
    const data = await this.call("GET", "/api/economy/gv-wallet");
    const wallet = asRecord(data.wallet ?? data, "wallet");
    return {
      balance: intField(wallet, "balance"),
      frozen: wallet.frozen === true || wallet.frozen === 1,
    };
  }

  async getGameBalance(gameId: string, ...rest: unknown[]): Promise<GameBalance> {
    rejectExtraArgs(rest, "getGameBalance");
    const id = requireId(gameId, "gameId");
    const data = await this.call("GET", `/api/games/${id}/wallet`);
    const wallet = asRecord(data.wallet ?? data, "wallet");
    return {
      gameId: id,
      balance: intField(wallet, "balance"),
      coinName: typeof wallet.coinName === "string" ? wallet.coinName : "G Coin",
    };
  }

  async getExchangeRate(gameId: string, ...rest: unknown[]): Promise<ExchangeRate> {
    rejectExtraArgs(rest, "getExchangeRate");
    const id = requireId(gameId, "gameId");
    const data = await this.call("GET", `/api/games/${id}/economy`);
    const economy = asRecord(data.economy ?? data, "economy");
    const rate = intField(economy, "exchangeRate", 1);
    if (rate > MAX_EXCHANGE_RATE) {
      throw new EconomyResponseError(
        `exchangeRate ${rate} exceeds platform maximum ${MAX_EXCHANGE_RATE}`,
      );
    }
    return {
      gameId: id,
      coinName: typeof economy.coinName === "string" ? economy.coinName : "G Coin",
      gPerGv: rate,
    };
  }

  async getCoinPackages(gameId: string, ...rest: unknown[]): Promise<CoinPackage[]> {
    rejectExtraArgs(rest, "getCoinPackages");
    const id = requireId(gameId, "gameId");
    const [rate, data] = await Promise.all([
      this.getExchangeRate(id),
      this.call("GET", `/api/games/${id}/coin-packages`),
    ]);
    const list = data.packages;
    if (!Array.isArray(list)) {
      throw new EconomyResponseError("packages must be an array");
    }
    return list.map((entry) => {
      const pkg = asRecord(entry, "package");
      const gvCost = intField(pkg, "gvCost", 1);
      const bonusG = pkg.bonusG === undefined ? 0 : intField(pkg, "bonusG");
      return {
        id: stringField(pkg, "id"),
        gvCost,
        bonusG,
        gReceived: gvCost * rate.gPerGv + bonusG,
      };
    });
  }

  async getShopItems(gameId: string, ...rest: unknown[]): Promise<ShopItem[]> {
    rejectExtraArgs(rest, "getShopItems");
    const id = requireId(gameId, "gameId");
    const data = await this.call("GET", `/api/games/${id}/shop`);
    const list = data.items;
    if (!Array.isArray(list)) {
      throw new EconomyResponseError("items must be an array");
    }
    return list.map((entry) => {
      const item = asRecord(entry, "shop item");
      const currency = item.priceCurrency;
      if (currency !== "GV" && currency !== "G") {
        throw new EconomyResponseError('priceCurrency must be "GV" or "G"');
      }
      return {
        id: stringField(item, "id"),
        name: stringField(item, "name"),
        description: typeof item.description === "string" ? item.description : "",
        priceCurrency: currency,
        priceAmount: intField(item, "priceAmount", 1),
      };
    });
  }

  private requireBoundGame(method: string): string {
    if (!this.boundGameId) {
      throw new SdkValidationError(
        `${method} requires the client to be bound to a game by the platform runtime`,
      );
    }
    return this.boundGameId;
  }

  private parsePurchaseResult(data: Record<string, unknown>): PurchaseResult {
    const tx = asRecord(data.transaction ?? data, "transaction");
    return {
      status: "completed",
      transactionId: stringField(tx, "id"),
      gvSpent: intField(tx, "gvSpent"),
      gReceived: tx.gReceived === undefined || tx.gReceived === null
        ? null
        : intField(tx, "gReceived"),
      gvBalanceAfter: intField(tx, "gvBalanceAfter"),
      gameBalanceAfter: tx.gameBalanceAfter === undefined || tx.gameBalanceAfter === null
        ? null
        : intField(tx, "gameBalanceAfter"),
    };
  }

  /**
   * Exchange GV Coin for this game's G Coin. The script supplies only the
   * package id; price and rate come from the server. The player must
   * confirm in platform UI before any purchase request is sent.
   */
  async purchaseGCoin(
    packageId: string,
    idempotencyKey: string,
    ...rest: unknown[]
  ): Promise<PurchaseResult> {
    rejectExtraArgs(rest, "purchaseGCoin");
    const gameId = this.requireBoundGame("purchaseGCoin");
    const pkgId = requireId(packageId, "packageId");
    const key = requireIdempotencyKey(idempotencyKey);

    const [wallet, rate, packages] = await Promise.all([
      this.getGVBalance(),
      this.getExchangeRate(gameId),
      this.getCoinPackages(gameId),
    ]);
    const pkg = packages.find((p) => p.id === pkgId);
    if (!pkg) {
      throw new SdkValidationError(`Unknown coin package for this game: ${pkgId}`);
    }
    const confirmed = await this.confirmPurchase({
      kind: "g-coin",
      gameId,
      gvCost: pkg.gvCost,
      gReceived: pkg.gReceived,
      exchangeRate: rate.gPerGv,
      gvBalanceBefore: wallet.balance,
      gvBalanceAfter: wallet.balance - pkg.gvCost,
    });
    if (!confirmed) return { status: "declined" };

    const data = await this.call("POST", `/api/games/${gameId}/coin-purchase`, {
      packageId: pkgId,
      idempotencyKey: key,
    });
    return this.parsePurchaseResult(data);
  }

  /**
   * Buy an approved shop item directly with GV Coin (only works when the
   * developer enabled direct GV purchases; the server enforces that).
   */
  async purchaseWithGV(
    itemId: string,
    idempotencyKey: string,
    ...rest: unknown[]
  ): Promise<PurchaseResult> {
    rejectExtraArgs(rest, "purchaseWithGV");
    const gameId = this.requireBoundGame("purchaseWithGV");
    const id = requireId(itemId, "itemId");
    const key = requireIdempotencyKey(idempotencyKey);

    const [wallet, items] = await Promise.all([
      this.getGVBalance(),
      this.getShopItems(gameId),
    ]);
    const item = items.find((i) => i.id === id);
    if (!item) {
      throw new SdkValidationError(`Unknown shop item for this game: ${id}`);
    }
    if (item.priceCurrency !== "GV") {
      throw new SdkValidationError(
        "This item is priced in G Coin; purchaseWithGV only buys GV-priced items",
      );
    }
    const confirmed = await this.confirmPurchase({
      kind: "shop-item",
      gameId,
      gvCost: item.priceAmount,
      itemName: item.name,
      gvBalanceBefore: wallet.balance,
      gvBalanceAfter: wallet.balance - item.priceAmount,
    });
    if (!confirmed) return { status: "declined" };

    const data = await this.call("POST", `/api/games/${gameId}/shop/purchase`, {
      itemId: id,
      idempotencyKey: key,
    });
    return this.parsePurchaseResult(data);
  }

  /**
   * The frozen object handed to developer scripts as `GameVerse.Economy`.
   * Note what is absent: no mint/credit/debit/setBalance/transfer, and no
   * way to pass a price or exchange rate.
   */
  scriptFacade(): Readonly<Record<string, unknown>> {
    return Object.freeze({
      getGVBalance: () => this.getGVBalance(),
      getGameBalance: (gameId: string) => this.getGameBalance(gameId),
      getExchangeRate: (gameId: string) => this.getExchangeRate(gameId),
      getCoinPackages: (gameId: string) => this.getCoinPackages(gameId),
      purchaseGCoin: (packageId: string, key: string, ...rest: unknown[]) =>
        this.purchaseGCoin(packageId, key, ...rest),
      getShopItems: (gameId: string) => this.getShopItems(gameId),
      purchaseWithGV: (itemId: string, key: string, ...rest: unknown[]) =>
        this.purchaseWithGV(itemId, key, ...rest),
    });
  }
}
