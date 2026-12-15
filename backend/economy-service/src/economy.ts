/**
 * GV Economy core domain logic.
 *
 * Money rules enforced here (never by clients):
 * - Integer amounts only. No floats anywhere in currency math.
 * - GV Coin is platform-controlled; developers can never mint/modify it.
 * - G Coin is per-game, developer sets the exchange rate (G per 1 GV),
 *   G can never convert back to GV or move between games.
 * - Every balance change writes an immutable ledger entry in the same
 *   store transaction as the balance update.
 * - Revenue is attributed once, at GV spend time (conversion or direct
 *   purchase). Spending G Coin later creates NO revenue (no double-count).
 * - Platform fee defaults to 0 and is only applied when explicitly
 *   configured (disclosed), never silently.
 */

export type Row = Record<string, string | number | null>;

export interface EconomyTx {
  get(table: string, key: Row): Promise<Row | null>;
  find(table: string, where: Row): Promise<Row[]>;
  insert(table: string, row: Row): Promise<void>;
  update(table: string, key: Row, patch: Row): Promise<void>;
  upsert(table: string, key: Row, row: Row): Promise<void>;
}

export interface EconomyStore {
  /** Runs fn atomically: all writes commit together or none do. */
  transaction<T>(fn: (tx: EconomyTx) => Promise<T>): Promise<T>;
  read<T>(fn: (tx: EconomyTx) => Promise<T>): Promise<T>;
}

export interface Actor {
  userId: string;
  role: "player" | "developer" | "moderator" | "admin";
}

export interface EconomyConfig {
  /** Basis points. Default 0 = 100% of eligible net proceeds to developer. */
  platformFeeBps?: number;
  processingFeeBps?: number;
  /** Admin-configured funding allocation: minor currency units per 1 GV spent. */
  eligibleValueMinorPerGv?: number;
  payoutMinMinor?: number;
  rateApprovalRequired?: boolean;
  maxExchangeRate?: number;
}

export class EconomyError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EconomyError";
    this.code = code;
  }
}

const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();

function assertInt(v: unknown, name: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw new EconomyError("invalid_amount", `${name} must be an integer between ${min} and ${max}`);
  }
  return v;
}

export class EconomyService {
  private locks = new Map<string, Promise<unknown>>();

  private store: EconomyStore;
  private config: EconomyConfig;
  constructor(store: EconomyStore, config: EconomyConfig = {}) {
    this.store = store;
    this.config = config;
  }

  /** Per-key async mutex: concurrent operations on one wallet serialize. */
  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    this.locks.set(key, prev.then(() => gate));
    await prev;
    try { return await fn(); } finally { release(); }
  }

  private async audit(tx: EconomyTx, actor: Actor, action: string,
    targetType: string, targetId: string, detail = ""): Promise<void> {
    await tx.insert("economy_audit_logs", {
      id: id(), actor_id: actor.userId, actor_role: actor.role, action,
      target_type: targetType, target_id: targetId, detail, created_at: now(),
    });
  }

  private async idempotent<T>(tx: EconomyTx, actor: Actor, operation: string,
    key: string, fn: () => Promise<T>): Promise<T> {
    if (!key || key.length > 200) throw new EconomyError("invalid_idempotency_key", "Idempotency key required");
    const existing = await tx.get("economy_idempotency_keys", { key });
    if (existing) {
      if (existing.user_id !== actor.userId || existing.operation !== operation) {
        throw new EconomyError("idempotency_conflict", "Idempotency key already used for another operation");
      }
      return JSON.parse(String(existing.result_json)) as T;
    }
    const result = await fn();
    await tx.insert("economy_idempotency_keys", {
      key, user_id: actor.userId, operation,
      result_json: JSON.stringify(result), created_at: now(),
    });
    return result;
  }

  // ---- GV wallet -------------------------------------------------------

  async getOrCreateGvWallet(userId: string): Promise<Row> {
    return this.store.transaction(async (tx) => {
      const existing = await tx.get("gv_wallets", { user_id: userId });
      if (existing) return existing;
      const wallet: Row = { user_id: userId, balance: 0, frozen: 0, updated_at: now() };
      await tx.insert("gv_wallets", wallet);
      return wallet;
    });
  }

  async gvBalance(userId: string): Promise<number> {
    const w = await this.getOrCreateGvWallet(userId);
    return Number(w.balance);
  }

  async gvTransactions(userId: string): Promise<Row[]> {
    return this.store.read((tx) => tx.find("gv_coin_ledger", { user_id: userId }));
  }

  /** Internal credit used by verified payments and admin adjustments only. */
  async creditGv(tx: EconomyTx, userId: string, amount: number,
    kind: string, referenceType: string, referenceId: string, idemKey: string): Promise<number> {
    assertInt(amount, "amount", 1);
    let wallet = await tx.get("gv_wallets", { user_id: userId });
    if (!wallet) {
      wallet = { user_id: userId, balance: 0, frozen: 0, updated_at: now() };
      await tx.insert("gv_wallets", wallet);
    }
    const balanceAfter = Number(wallet.balance) + amount;
    await tx.update("gv_wallets", { user_id: userId }, { balance: balanceAfter, updated_at: now() });
    await tx.insert("gv_coin_ledger", {
      id: id(), user_id: userId, kind, amount, balance_after: balanceAfter,
      reference_type: referenceType, reference_id: referenceId,
      idempotency_key: idemKey, created_at: now(),
    });
    return balanceAfter;
  }

  private async debitGv(tx: EconomyTx, userId: string, amount: number,
    kind: string, referenceType: string, referenceId: string, idemKey: string): Promise<number> {
    const wallet = await tx.get("gv_wallets", { user_id: userId });
    if (!wallet) throw new EconomyError("insufficient_balance", "Insufficient GV Coin balance");
    if (Number(wallet.frozen) === 1) throw new EconomyError("wallet_frozen", "GV wallet is frozen");
    const balance = Number(wallet.balance);
    if (balance < amount) throw new EconomyError("insufficient_balance", "Insufficient GV Coin balance");
    const balanceAfter = balance - amount;
    await tx.update("gv_wallets", { user_id: userId }, { balance: balanceAfter, updated_at: now() });
    await tx.insert("gv_coin_ledger", {
      id: id(), user_id: userId, kind, amount: -amount, balance_after: balanceAfter,
      reference_type: referenceType, reference_id: referenceId,
      idempotency_key: idemKey, created_at: now(),
    });
    return balanceAfter;
  }

  // ---- Developer economy settings --------------------------------------

  private async requireGameOwner(tx: EconomyTx, actor: Actor, gameId: string): Promise<Row> {
    const game = await tx.get("games", { id: gameId });
    if (!game) throw new EconomyError("game_not_found", "Game not found");
    if (game.developer_id !== actor.userId && actor.role !== "admin") {
      throw new EconomyError("forbidden", "Only the game's developer can manage its economy");
    }
    return game;
  }

  async getSettings(gameId: string): Promise<Row | null> {
    return this.store.read((tx) => tx.get("game_economy_settings", { game_id: gameId }));
  }

  async updateSettings(actor: Actor, gameId: string, patch: {
    coinName?: string; coinIconUrl?: string | null;
    gCoinEnabled?: boolean; directGvPurchasesEnabled?: boolean;
    minPurchaseGv?: number; maxPurchaseGv?: number;
  }): Promise<Row> {
    return this.store.transaction(async (tx) => {
      await this.requireGameOwner(tx, actor, gameId);
      const existing = await tx.get("game_economy_settings", { game_id: gameId });
      const row: Row = existing ?? {
        game_id: gameId, coin_name: "G Coin", coin_icon_url: null,
        g_coin_enabled: 0, direct_gv_purchases_enabled: 0, exchange_rate: 100,
        min_purchase_gv: 1, max_purchase_gv: 1000, updated_at: now(),
      };
      if (patch.coinName !== undefined) {
        if (!patch.coinName.trim() || patch.coinName.length > 40) {
          throw new EconomyError("invalid_settings", "Coin name must be 1-40 characters");
        }
        row.coin_name = patch.coinName.trim();
      }
      if (patch.coinIconUrl !== undefined) row.coin_icon_url = patch.coinIconUrl;
      if (patch.gCoinEnabled !== undefined) row.g_coin_enabled = patch.gCoinEnabled ? 1 : 0;
      if (patch.directGvPurchasesEnabled !== undefined) {
        row.direct_gv_purchases_enabled = patch.directGvPurchasesEnabled ? 1 : 0;
      }
      if (patch.minPurchaseGv !== undefined) row.min_purchase_gv = assertInt(patch.minPurchaseGv, "minPurchaseGv", 1);
      if (patch.maxPurchaseGv !== undefined) row.max_purchase_gv = assertInt(patch.maxPurchaseGv, "maxPurchaseGv", 1);
      if (Number(row.max_purchase_gv) < Number(row.min_purchase_gv)) {
        throw new EconomyError("invalid_settings", "maxPurchaseGv must be >= minPurchaseGv");
      }
      row.updated_at = now();
      await tx.upsert("game_economy_settings", { game_id: gameId }, row);
      await this.audit(tx, actor, "economy.settings.update", "game", gameId);
      return row;
    });
  }

  async setExchangeRate(actor: Actor, gameId: string, newRate: number, reason = ""): Promise<Row> {
    const max = this.config.maxExchangeRate ?? 100000;
    assertInt(newRate, "exchangeRate", 1, max);
    return this.store.transaction(async (tx) => {
      const game = await this.requireGameOwner(tx, actor, gameId);
      let settings = await tx.get("game_economy_settings", { game_id: gameId });
      if (!settings) {
        settings = {
          game_id: gameId, coin_name: "G Coin", coin_icon_url: null,
          g_coin_enabled: 0, direct_gv_purchases_enabled: 0, exchange_rate: 100,
          min_purchase_gv: 1, max_purchase_gv: 1000, updated_at: now(),
        };
        await tx.insert("game_economy_settings", settings);
      }
      const previous = Number(settings.exchange_rate);
      const pending = this.config.rateApprovalRequired === true && actor.role !== "admin";
      const history: Row = {
        id: id(), game_id: gameId, developer_id: String(game.developer_id),
        previous_rate: previous, new_rate: newRate,
        status: pending ? "pending_approval" : "active",
        reason, effective_at: now(),
      };
      await tx.insert("game_exchange_rate_history", history);
      if (!pending) {
        // Only future purchases use the new rate; past orders keep theirs.
        await tx.update("game_economy_settings", { game_id: gameId },
          { exchange_rate: newRate, updated_at: now() });
      }
      await this.audit(tx, actor, "economy.exchange_rate.set", "game", gameId,
        `${previous} -> ${newRate}${pending ? " (pending approval)" : ""}`);
      return history;
    });
  }

  async exchangeRateHistory(gameId: string): Promise<Row[]> {
    return this.store.read((tx) => tx.find("game_exchange_rate_history", { game_id: gameId }));
  }

  async createCoinPackage(actor: Actor, gameId: string, gvCost: number, bonusG = 0): Promise<Row> {
    assertInt(gvCost, "gvCost", 1);
    assertInt(bonusG, "bonusG", 0);
    return this.store.transaction(async (tx) => {
      await this.requireGameOwner(tx, actor, gameId);
      const pkg: Row = {
        id: id(), game_id: gameId, gv_cost: gvCost, bonus_g: bonusG,
        active: 1, created_at: now(),
      };
      await tx.insert("game_coin_packages", pkg);
      await this.audit(tx, actor, "economy.package.create", "game", gameId, `${gvCost} GV +${bonusG} bonus`);
      return pkg;
    });
  }

  async updateCoinPackage(actor: Actor, gameId: string, packageId: string,
    patch: { gvCost?: number; bonusG?: number; active?: boolean }): Promise<Row> {
    return this.store.transaction(async (tx) => {
      await this.requireGameOwner(tx, actor, gameId);
      const pkg = await tx.get("game_coin_packages", { id: packageId });
      if (!pkg || pkg.game_id !== gameId) throw new EconomyError("package_not_found", "Package not found");
      const next: Row = { ...pkg };
      if (patch.gvCost !== undefined) next.gv_cost = assertInt(patch.gvCost, "gvCost", 1);
      if (patch.bonusG !== undefined) next.bonus_g = assertInt(patch.bonusG, "bonusG", 0);
      if (patch.active !== undefined) next.active = patch.active ? 1 : 0;
      await tx.update("game_coin_packages", { id: packageId }, next);
      return next;
    });
  }

  async listCoinPackages(gameId: string): Promise<Row[]> {
    const rows = await this.store.read((tx) => tx.find("game_coin_packages", { game_id: gameId }));
    return rows.filter((r) => Number(r.active) === 1);
  }

  /** Server-side preview math. Client-supplied rates/prices are never accepted. */
  previewConversion(settings: Row, pkg: Row): { gvCost: number; gReceived: number; rate: number } {
    const rate = Number(settings.exchange_rate);
    const gvCost = Number(pkg.gv_cost);
    return { gvCost, rate, gReceived: gvCost * rate + Number(pkg.bonus_g) };
  }

  // ---- Developer revenue ------------------------------------------------

  /**
   * Attribute eligible revenue once for a GV spend. Gross value comes from
   * the admin-configured funding allocation, not assumed GV face value.
   */
  private async attributeRevenue(tx: EconomyTx, developerId: string, gameId: string,
    gvSpent: number, referenceId: string, idemKey: string): Promise<string> {
    const perGv = this.config.eligibleValueMinorPerGv ?? 0;
    const gross = gvSpent * perGv;
    const processingFee = Math.floor(gross * (this.config.processingFeeBps ?? 0) / 10000);
    const platformFee = Math.floor(gross * (this.config.platformFeeBps ?? 0) / 10000);
    const net = gross - processingFee - platformFee;

    let earnings = await tx.get("developer_earnings", { developer_id: developerId });
    if (!earnings) {
      earnings = {
        developer_id: developerId, pending_minor: 0, available_minor: 0,
        withdrawn_minor: 0, currency: "USD", updated_at: now(),
      };
      await tx.insert("developer_earnings", earnings);
    }
    const saleId = id();
    await tx.insert("developer_earnings_ledger", {
      id: saleId, developer_id: developerId, game_id: gameId, kind: "sale",
      amount_minor: gross, gross_minor: gross, gv_amount: gvSpent,
      reference_type: "purchase_order", reference_id: referenceId,
      idempotency_key: `${idemKey}:revenue`, created_at: now(),
    });
    if (processingFee > 0) {
      await tx.insert("developer_earnings_ledger", {
        id: id(), developer_id: developerId, game_id: gameId, kind: "processing_fee",
        amount_minor: -processingFee, gross_minor: gross, gv_amount: gvSpent,
        reference_type: "purchase_order", reference_id: referenceId,
        idempotency_key: `${idemKey}:processing_fee`, created_at: now(),
      });
    }
    if (platformFee > 0) {
      await tx.insert("developer_earnings_ledger", {
        id: id(), developer_id: developerId, game_id: gameId, kind: "platform_fee",
        amount_minor: -platformFee, gross_minor: gross, gv_amount: gvSpent,
        reference_type: "purchase_order", reference_id: referenceId,
        idempotency_key: `${idemKey}:platform_fee`, created_at: now(),
      });
    }
    await tx.update("developer_earnings", { developer_id: developerId }, {
      pending_minor: Number(earnings.pending_minor) + net, updated_at: now(),
    });
    return saleId;
  }

  /** Refund/chargeback/tax/adjustment: separate negative ledger line. */
  async applyRevenueAdjustment(actor: Actor, developerId: string, gameId: string | null,
    kind: "refund" | "chargeback" | "tax" | "adjustment", amountMinor: number,
    referenceId: string, idemKey: string): Promise<Row> {
    if (actor.role !== "admin" && actor.role !== "moderator") {
      throw new EconomyError("forbidden", "Only staff can adjust developer revenue");
    }
    assertInt(amountMinor, "amountMinor", 1);
    return this.store.transaction(async (tx) =>
      this.idempotent(tx, actor, `revenue.${kind}`, idemKey, async () => {
        let earnings = await tx.get("developer_earnings", { developer_id: developerId });
        if (!earnings) {
          earnings = {
            developer_id: developerId, pending_minor: 0, available_minor: 0,
            withdrawn_minor: 0, currency: "USD", updated_at: now(),
          };
          await tx.insert("developer_earnings", earnings);
        }
        const entry: Row = {
          id: id(), developer_id: developerId, game_id: gameId, kind,
          amount_minor: -amountMinor, gross_minor: 0, gv_amount: 0,
          reference_type: kind, reference_id: referenceId,
          idempotency_key: `${idemKey}:ledger`, created_at: now(),
        };
        await tx.insert("developer_earnings_ledger", entry);
        // Claw back from available first, then pending; may go negative as debt.
        let remaining = amountMinor;
        const available = Number(earnings.available_minor);
        const fromAvailable = Math.min(available, remaining);
        remaining -= fromAvailable;
        await tx.update("developer_earnings", { developer_id: developerId }, {
          available_minor: available - fromAvailable,
          pending_minor: Number(earnings.pending_minor) - remaining,
          updated_at: now(),
        });
        await this.audit(tx, actor, `economy.revenue.${kind}`, "developer", developerId, String(amountMinor));
        return entry;
      }));
  }

  // ---- GV -> G conversion ----------------------------------------------

  async convertGvToG(actor: Actor, gameId: string, packageId: string,
    idempotencyKey: string): Promise<Row> {
    await this.checkVelocity(actor.userId, gameId);
    return this.withLock(`gv:${actor.userId}`, () =>
      this.store.transaction(async (tx) =>
        this.idempotent(tx, actor, "g_coin_conversion", idempotencyKey, async () => {
          const game = await tx.get("games", { id: gameId });
          if (!game) throw new EconomyError("game_not_found", "Game not found");
          const settings = await tx.get("game_economy_settings", { game_id: gameId });
          if (!settings || Number(settings.g_coin_enabled) !== 1) {
            throw new EconomyError("g_coin_disabled", "G Coin purchases are not enabled for this game");
          }
          const pkg = await tx.get("game_coin_packages", { id: packageId });
          if (!pkg || pkg.game_id !== gameId || Number(pkg.active) !== 1) {
            throw new EconomyError("package_not_found", "Package not found or inactive");
          }
          const { gvCost, gReceived, rate } = this.previewConversion(settings, pkg);
          if (gvCost < Number(settings.min_purchase_gv) || gvCost > Number(settings.max_purchase_gv)) {
            throw new EconomyError("purchase_limit", "Package is outside this game's purchase limits");
          }

          const orderId = id();
          const gvBalanceAfter = await this.debitGv(tx, actor.userId, gvCost,
            "conversion_out", "purchase_order", orderId, `${idempotencyKey}:gv`);

          let gameWallet = await tx.get("game_wallets", { user_id: actor.userId, game_id: gameId });
          if (!gameWallet) {
            gameWallet = { user_id: actor.userId, game_id: gameId, balance: 0, updated_at: now() };
            await tx.insert("game_wallets", gameWallet);
          }
          const gBalanceAfter = Number(gameWallet.balance) + gReceived;
          await tx.update("game_wallets", { user_id: actor.userId, game_id: gameId },
            { balance: gBalanceAfter, updated_at: now() });
          await tx.insert("game_coin_ledger", {
            id: id(), user_id: actor.userId, game_id: gameId, kind: "conversion_in",
            amount: gReceived, balance_after: gBalanceAfter, exchange_rate: rate,
            reference_type: "purchase_order", reference_id: orderId,
            idempotency_key: `${idempotencyKey}:g`, created_at: now(),
          });

          const revenueEntryId = await this.attributeRevenue(
            tx, String(game.developer_id), gameId, gvCost, orderId, idempotencyKey);
          const order: Row = {
            id: orderId, user_id: actor.userId, game_id: gameId,
            developer_id: String(game.developer_id), kind: "g_coin_conversion",
            package_id: packageId, item_id: null, gv_spent: gvCost,
            g_received: gReceived, g_spent: 0, exchange_rate: rate,
            status: "completed", idempotency_key: idempotencyKey,
            revenue_entry_id: revenueEntryId, created_at: now(),
          };
          await tx.insert("game_purchase_orders", order);
          return { ...order, gv_balance_after: gvBalanceAfter, g_balance_after: gBalanceAfter };
        })));
  }

  async gameWallet(userId: string, gameId: string): Promise<Row> {
    return this.store.transaction(async (tx) => {
      const existing = await tx.get("game_wallets", { user_id: userId, game_id: gameId });
      if (existing) return existing;
      const wallet: Row = { user_id: userId, game_id: gameId, balance: 0, updated_at: now() };
      await tx.insert("game_wallets", wallet);
      return wallet;
    });
  }

  /**
   * Spend G Coin inside a game. This NEVER creates developer revenue:
   * revenue was already attributed when GV was spent (no double-counting).
   */
  async spendGCoin(actor: Actor, gameId: string, amount: number,
    reference: string, idempotencyKey: string): Promise<Row> {
    assertInt(amount, "amount", 1);
    return this.withLock(`g:${actor.userId}:${gameId}`, () =>
      this.store.transaction(async (tx) =>
        this.idempotent(tx, actor, "g_coin_spend", idempotencyKey, async () => {
          const wallet = await tx.get("game_wallets", { user_id: actor.userId, game_id: gameId });
          if (!wallet || Number(wallet.balance) < amount) {
            throw new EconomyError("insufficient_balance", "Insufficient G Coin balance for this game");
          }
          const balanceAfter = Number(wallet.balance) - amount;
          await tx.update("game_wallets", { user_id: actor.userId, game_id: gameId },
            { balance: balanceAfter, updated_at: now() });
          const entry: Row = {
            id: id(), user_id: actor.userId, game_id: gameId, kind: "spend",
            amount: -amount, balance_after: balanceAfter, exchange_rate: null,
            reference_type: "in_game", reference_id: reference,
            idempotency_key: `${idempotencyKey}:spend`, created_at: now(),
          };
          await tx.insert("game_coin_ledger", entry);
          return { ...entry, g_balance_after: balanceAfter };
        })));
  }

  // ---- Direct GV shop purchases -----------------------------------------

  async createShopItem(actor: Actor, gameId: string, input: {
    name: string; description?: string; priceCurrency: "GV" | "G";
    priceAmount: number; purchaseLimit?: number | null;
  }): Promise<Row> {
    if (!input.name?.trim() || input.name.length > 80) {
      throw new EconomyError("invalid_item", "Item name must be 1-80 characters");
    }
    if (input.priceCurrency !== "GV" && input.priceCurrency !== "G") {
      throw new EconomyError("invalid_item", "priceCurrency must be GV or G");
    }
    assertInt(input.priceAmount, "priceAmount", 1);
    if (input.purchaseLimit != null) assertInt(input.purchaseLimit, "purchaseLimit", 1);
    return this.store.transaction(async (tx) => {
      const game = await this.requireGameOwner(tx, actor, gameId);
      const item: Row = {
        id: id(), game_id: gameId, developer_id: String(game.developer_id),
        name: input.name, description: input.description ?? "",
        price_currency: input.priceCurrency, price_amount: input.priceAmount,
        purchase_limit: input.purchaseLimit ?? null,
        approval_status: "pending", active: 0, created_at: now(),
      };
      await tx.insert("game_shop_items", item);
      await this.audit(tx, actor, "economy.shop.create", "shop_item", String(item.id));
      return item;
    });
  }

  async approveShopItem(actor: Actor, itemId: string, approve: boolean): Promise<Row> {
    if (actor.role !== "admin" && actor.role !== "moderator") {
      throw new EconomyError("forbidden", "Only staff can approve shop items");
    }
    return this.store.transaction(async (tx) => {
      const item = await tx.get("game_shop_items", { id: itemId });
      if (!item) throw new EconomyError("item_not_found", "Shop item not found");
      const next: Row = {
        ...item, approval_status: approve ? "approved" : "rejected", active: approve ? 1 : 0,
      };
      await tx.update("game_shop_items", { id: itemId }, next);
      await this.audit(tx, actor, approve ? "economy.shop.approve" : "economy.shop.reject",
        "shop_item", itemId);
      return next;
    });
  }

  /** Owner view: all own items incl. pending/rejected. */
  async listOwnShopItems(actor: Actor, gameId: string): Promise<Row[]> {
    return this.store.transaction(async (tx) => {
      await this.requireGameOwner(tx, actor, gameId);
      return tx.find("game_shop_items", { game_id: gameId });
    });
  }

  async listShopItems(gameId: string): Promise<Row[]> {
    const rows = await this.store.read((tx) => tx.find("game_shop_items", { game_id: gameId }));
    return rows.filter((r) => Number(r.active) === 1 && r.approval_status === "approved");
  }

  async purchaseWithGv(actor: Actor, gameId: string, itemId: string,
    idempotencyKey: string): Promise<Row> {
    return this.withLock(`gv:${actor.userId}`, () =>
      this.store.transaction(async (tx) =>
        this.idempotent(tx, actor, "direct_gv_item", idempotencyKey, async () => {
          const settings = await tx.get("game_economy_settings", { game_id: gameId });
          if (!settings || Number(settings.direct_gv_purchases_enabled) !== 1) {
            throw new EconomyError("direct_gv_disabled", "Direct GV purchases are not enabled for this game");
          }
          const item = await tx.get("game_shop_items", { id: itemId });
          if (!item || item.game_id !== gameId || Number(item.active) !== 1
            || item.approval_status !== "approved" || item.price_currency !== "GV") {
            throw new EconomyError("item_unavailable", "Item is not available for direct GV purchase");
          }
          // Price always comes from the server record, never the client.
          const price = Number(item.price_amount);
          if (item.purchase_limit != null) {
            const prior = await tx.find("game_purchase_orders", { user_id: actor.userId, item_id: itemId });
            const completed = prior.filter((o) => o.status === "completed").length;
            if (completed >= Number(item.purchase_limit)) {
              throw new EconomyError("purchase_limit", "Purchase limit reached for this item");
            }
          }
          const orderId = id();
          const gvBalanceAfter = await this.debitGv(tx, actor.userId, price,
            "direct_purchase", "purchase_order", orderId, `${idempotencyKey}:gv`);
          const revenueEntryId = await this.attributeRevenue(
            tx, String(item.developer_id), gameId, price, orderId, idempotencyKey);
          const order: Row = {
            id: orderId, user_id: actor.userId, game_id: gameId,
            developer_id: String(item.developer_id), kind: "direct_gv_item",
            package_id: null, item_id: itemId, gv_spent: price,
            g_received: 0, g_spent: 0, exchange_rate: null,
            status: "completed", idempotency_key: idempotencyKey,
            revenue_entry_id: revenueEntryId, created_at: now(),
          };
          await tx.insert("game_purchase_orders", order);
          return { ...order, gv_balance_after: gvBalanceAfter };
        })));
  }

  // ---- Earnings & payouts ------------------------------------------------

  async earningsView(actor: Actor, developerId: string): Promise<Record<string, unknown>> {
    if (actor.userId !== developerId && actor.role !== "admin") {
      throw new EconomyError("forbidden", "Developers can only view their own earnings");
    }
    return this.store.read(async (tx) => {
      const earnings = await tx.get("developer_earnings", { developer_id: developerId });
      const ledger = await tx.find("developer_earnings_ledger", { developer_id: developerId });
      const sum = (kind: string) => ledger.filter((e) => e.kind === kind)
        .reduce((s, e) => s + Number(e.amount_minor), 0);
      const byGame: Record<string, number> = {};
      for (const e of ledger) {
        if (e.game_id) byGame[String(e.game_id)] = (byGame[String(e.game_id)] ?? 0) + Number(e.amount_minor);
      }
      return {
        pendingMinor: Number(earnings?.pending_minor ?? 0),
        availableMinor: Number(earnings?.available_minor ?? 0),
        withdrawnMinor: Number(earnings?.withdrawn_minor ?? 0),
        grossMinor: ledger.reduce((s, e) => s + Number(e.gross_minor), 0),
        processingFeesMinor: -sum("processing_fee"),
        platformFeesMinor: -sum("platform_fee"),
        refundsMinor: -sum("refund"),
        chargebacksMinor: -sum("chargeback"),
        netMinor: ledger.filter((e) => e.kind !== "payout").reduce((s, e) => s + Number(e.amount_minor), 0),
        byGame, ledger,
      };
    });
  }

  /** Move pending earnings to available (e.g. after refund window). Staff/system. */
  async releaseEarnings(actor: Actor, developerId: string, amountMinor: number): Promise<Row> {
    if (actor.role !== "admin" && actor.role !== "moderator") {
      throw new EconomyError("forbidden", "Only staff can release earnings");
    }
    assertInt(amountMinor, "amountMinor", 1);
    return this.store.transaction(async (tx) => {
      const earnings = await tx.get("developer_earnings", { developer_id: developerId });
      if (!earnings || Number(earnings.pending_minor) < amountMinor) {
        throw new EconomyError("insufficient_pending", "Not enough pending earnings to release");
      }
      const next: Row = {
        ...earnings,
        pending_minor: Number(earnings.pending_minor) - amountMinor,
        available_minor: Number(earnings.available_minor) + amountMinor,
        updated_at: now(),
      };
      await tx.update("developer_earnings", { developer_id: developerId }, next);
      return next;
    });
  }

  async addPayoutAccount(actor: Actor, method: string, accountReference: string,
    verified: boolean): Promise<Row> {
    // accountReference is a provider-side reference, never raw bank/card data.
    if (!method.trim() || method.length > 40 || !accountReference.trim()
      || accountReference.length > 120) {
      throw new EconomyError("invalid_payout_account", "Method and account reference are required");
    }
    return this.store.transaction(async (tx) => {
      const row: Row = {
        id: id(), developer_id: actor.userId, method,
        account_reference: accountReference, verified: verified ? 1 : 0, created_at: now(),
      };
      await tx.insert("developer_payout_accounts", row);
      return row;
    });
  }

  async listPayoutAccounts(actor: Actor): Promise<Row[]> {
    return this.store.read((tx) =>
      tx.find("developer_payout_accounts", { developer_id: actor.userId }));
  }

  async requestPayout(actor: Actor, payoutAccountId: string, amountMinor: number,
    idempotencyKey: string): Promise<Row> {
    assertInt(amountMinor, "amountMinor", 1);
    const min = this.config.payoutMinMinor ?? 1000;
    if (amountMinor < min) {
      throw new EconomyError("below_minimum", `Minimum payout is ${min} minor units`);
    }
    return this.withLock(`payout:${actor.userId}`, () =>
      this.store.transaction(async (tx) =>
        this.idempotent(tx, actor, "payout_request", idempotencyKey, async () => {
          const account = await tx.get("developer_payout_accounts", { id: payoutAccountId });
          if (!account || account.developer_id !== actor.userId) {
            throw new EconomyError("payout_account_not_found", "Payout account not found");
          }
          if (Number(account.verified) !== 1) {
            throw new EconomyError("payout_account_unverified", "Payout account must be verified first");
          }
          const earnings = await tx.get("developer_earnings", { developer_id: actor.userId });
          const available = Number(earnings?.available_minor ?? 0);
          if (!earnings || available < amountMinor) {
            throw new EconomyError("insufficient_available", "Insufficient available earnings");
          }
          // Reserve funds immediately so duplicate requests cannot overdraw.
          await tx.update("developer_earnings", { developer_id: actor.userId }, {
            available_minor: available - amountMinor, updated_at: now(),
          });
          const request: Row = {
            id: id(), developer_id: actor.userId, payout_account_id: payoutAccountId,
            amount_minor: amountMinor, currency: String(earnings.currency ?? "USD"),
            status: "pending", rejection_reason: "",
            idempotency_key: idempotencyKey, created_at: now(), decided_at: null,
          };
          await tx.insert("developer_payout_requests", request);
          await tx.insert("developer_payout_events", {
            id: id(), payout_request_id: String(request.id),
            event_type: "requested", detail: "", created_at: now(),
          });
          return request;
        })));
  }

  private static PAYOUT_FLOW: Record<string, string[]> = {
    pending: ["under_review", "approved", "rejected"],
    under_review: ["approved", "rejected"],
    approved: ["processing", "rejected"],
    processing: ["paid", "reversed"],
    paid: ["reversed"],
    rejected: [],
    reversed: [],
  };

  async transitionPayout(actor: Actor, payoutId: string, next: string, reason = ""): Promise<Row> {
    if (actor.role !== "admin") {
      throw new EconomyError("forbidden", "Only admins can decide payouts");
    }
    return this.store.transaction(async (tx) => {
      const request = await tx.get("developer_payout_requests", { id: payoutId });
      if (!request) throw new EconomyError("payout_not_found", "Payout request not found");
      const allowed = EconomyService.PAYOUT_FLOW[String(request.status)] ?? [];
      if (!allowed.includes(next)) {
        throw new EconomyError("invalid_transition",
          `Payout cannot go from ${request.status} to ${next}`);
      }
      const amount = Number(request.amount_minor);
      const earnings = await tx.get("developer_earnings", { developer_id: String(request.developer_id) });
      if (earnings) {
        const patch: Row = { updated_at: now() };
        if (next === "paid") {
          patch.withdrawn_minor = Number(earnings.withdrawn_minor) + amount;
        } else if (next === "rejected" || (next === "reversed" && request.status !== "paid")) {
          // Return reserved funds.
          patch.available_minor = Number(earnings.available_minor) + amount;
        } else if (next === "reversed" && request.status === "paid") {
          patch.withdrawn_minor = Number(earnings.withdrawn_minor) - amount;
          patch.available_minor = Number(earnings.available_minor) + amount;
        }
        await tx.update("developer_earnings", { developer_id: String(request.developer_id) }, patch);
        if (next === "paid") {
          await tx.insert("developer_earnings_ledger", {
            id: id(), developer_id: String(request.developer_id), game_id: null,
            kind: "payout", amount_minor: -amount, gross_minor: 0, gv_amount: 0,
            reference_type: "payout_request", reference_id: payoutId,
            idempotency_key: `payout:${payoutId}:paid`, created_at: now(),
          });
        }
      }
      const updated: Row = {
        ...request, status: next,
        rejection_reason: next === "rejected" ? reason : String(request.rejection_reason ?? ""),
        decided_at: now(),
      };
      await tx.update("developer_payout_requests", { id: payoutId }, updated);
      await tx.insert("developer_payout_events", {
        id: id(), payout_request_id: payoutId, event_type: next,
        detail: reason, created_at: now(),
      });
      await this.audit(tx, actor, `economy.payout.${next}`, "payout_request", payoutId, reason);
      return updated;
    });
  }

  async listPayouts(actor: Actor, developerId: string): Promise<Row[]> {
    if (actor.userId !== developerId && actor.role !== "admin") {
      throw new EconomyError("forbidden", "Developers can only view their own payouts");
    }
    return this.store.read((tx) =>
      tx.find("developer_payout_requests", { developer_id: developerId }));
  }

  // ---- Admin adjustments, freeze, fraud, reconciliation ------------------

  async adminAdjustGv(actor: Actor, userId: string, delta: number, reason: string,
    idempotencyKey: string): Promise<Row> {
    if (actor.role !== "admin") throw new EconomyError("forbidden", "Only admins can adjust balances");
    if (!reason.trim()) throw new EconomyError("reason_required", "A documented reason is required");
    if (!Number.isInteger(delta) || delta === 0) {
      throw new EconomyError("invalid_amount", "Adjustment must be a non-zero integer");
    }
    return this.withLock(`gv:${userId}`, () =>
      this.store.transaction(async (tx) =>
        this.idempotent(tx, actor, "admin_adjustment", idempotencyKey, async () => {
          let balanceAfter: number;
          if (delta > 0) {
            balanceAfter = await this.creditGv(tx, userId, delta,
              "admin_adjustment", "admin", actor.userId, `${idempotencyKey}:ledger`);
          } else {
            balanceAfter = await this.debitGv(tx, userId, -delta,
              "admin_adjustment", "admin", actor.userId, `${idempotencyKey}:ledger`);
          }
          await this.audit(tx, actor, "economy.admin_adjustment", "user", userId,
            `${delta}: ${reason}`);
          return { user_id: userId, delta, balance_after: balanceAfter, reason };
        })));
  }

  async setWalletFrozen(actor: Actor, userId: string, frozen: boolean, reason: string): Promise<Row> {
    if (actor.role !== "admin") throw new EconomyError("forbidden", "Only admins can freeze wallets");
    if (!reason.trim()) throw new EconomyError("reason_required", "A documented reason is required");
    return this.store.transaction(async (tx) => {
      const wallet = await tx.get("gv_wallets", { user_id: userId });
      if (!wallet) throw new EconomyError("wallet_not_found", "GV wallet not found");
      const next: Row = { ...wallet, frozen: frozen ? 1 : 0, updated_at: now() };
      await tx.update("gv_wallets", { user_id: userId }, next);
      await this.audit(tx, actor, frozen ? "economy.wallet.freeze" : "economy.wallet.unfreeze",
        "user", userId, reason);
      return next;
    });
  }

  /** Velocity + large-amount fraud flags. Flags for review; does not block alone. */
  private async checkVelocity(userId: string, gameId: string): Promise<void> {
    const orders = await this.store.read((tx) => tx.find("game_purchase_orders", { user_id: userId }));
    const cutoff = Date.now() - 60_000;
    const recent = orders.filter((o) => Date.parse(String(o.created_at)) >= cutoff);
    if (recent.length >= 10) {
      await this.store.transaction(async (tx) => tx.insert("economy_fraud_flags", {
        id: id(), user_id: userId, game_id: gameId, flag_type: "velocity",
        detail: `${recent.length} purchases in 60s`, status: "open", created_at: now(),
      }));
      throw new EconomyError("rate_limited", "Too many purchases in a short window");
    }
  }

  async flagLargeAmount(userId: string, gameId: string, gvAmount: number): Promise<boolean> {
    if (gvAmount < 10000) return false;
    await this.store.transaction(async (tx) => {
      await tx.insert("economy_fraud_flags", {
        id: id(), user_id: userId, game_id: gameId, flag_type: "large_amount",
        detail: `${gvAmount} GV`, status: "open", created_at: now(),
      });
    });
    return true;
  }

  /** Recompute a GV balance from its immutable ledger and compare. */
  async reconcileGvWallet(userId: string): Promise<Row> {
    return this.store.transaction(async (tx) => {
      const wallet = await tx.get("gv_wallets", { user_id: userId });
      const ledger = await tx.find("gv_coin_ledger", { user_id: userId });
      const expected = ledger.reduce((s, e) => s + Number(e.amount), 0);
      const actual = Number(wallet?.balance ?? 0);
      const record: Row = {
        id: id(), scope: `gv_wallet:${userId}`, expected, actual,
        difference: actual - expected,
        status: actual === expected ? "ok" : "mismatch", created_at: now(),
      };
      await tx.insert("economy_reconciliation_records", record);
      return record;
    });
  }

  async adminOverview(actor: Actor): Promise<Record<string, unknown>> {
    if (actor.role !== "admin") throw new EconomyError("forbidden", "Admin only");
    return this.store.read(async (tx) => {
      const wallets = await tx.find("gv_wallets", {});
      const ledger = await tx.find("gv_coin_ledger", {});
      const orders = await tx.find("game_purchase_orders", {});
      const earnings = await tx.find("developer_earnings_ledger", {});
      const payouts = await tx.find("developer_payout_requests", {});
      const issued = ledger.filter((e) => Number(e.amount) > 0)
        .reduce((s, e) => s + Number(e.amount), 0);
      const liability = wallets.reduce((s, w) => s + Number(w.balance), 0);
      return {
        gvIssued: issued,
        gvLiabilityUnspent: liability,
        conversions: orders.filter((o) => o.kind === "g_coin_conversion").length,
        directPurchases: orders.filter((o) => o.kind === "direct_gv_item").length,
        developerRevenueNetMinor: earnings.reduce((s, e) => s + Number(e.amount_minor), 0),
        outstandingPayouts: payouts.filter((p) =>
          ["pending", "under_review", "approved", "processing"].includes(String(p.status))).length,
      };
    });
  }
}
