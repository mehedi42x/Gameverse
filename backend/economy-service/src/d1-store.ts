/**
 * Production D1 adapter.
 *
 * Writes inside a transaction are buffered and executed as one D1 batch
 * (atomic) at commit. Reads overlay buffered writes so the service sees
 * its own changes. Cross-isolate concurrency still needs coordination
 * (per-wallet Durable Object) before real-money launch — see README.
 */
import type { EconomyStore, EconomyTx, Row } from "./economy.ts";

/** Whitelisted tables and their primary-key columns. */
const TABLES: Record<string, string[]> = {
  users: ["id"], games: ["id"],
  gv_wallets: ["user_id"], gv_coin_ledger: ["id"], gv_coin_packages: ["id"],
  gv_payment_orders: ["id"], gv_payment_events: ["id"], gv_refunds: ["id"],
  gv_chargebacks: ["id"], game_economy_settings: ["game_id"],
  game_exchange_rate_history: ["id"], game_coin_packages: ["id"],
  game_wallets: ["user_id", "game_id"], game_coin_ledger: ["id"],
  game_shop_items: ["id"], game_purchase_orders: ["id"],
  game_purchase_events: ["id"], developer_earnings: ["developer_id"],
  developer_earnings_ledger: ["id"], developer_payout_accounts: ["id"],
  developer_payout_requests: ["id"], developer_payout_events: ["id"],
  economy_audit_logs: ["id"], economy_idempotency_keys: ["key"],
  economy_fraud_flags: ["id"], economy_reconciliation_records: ["id"],
};

function pkOf(table: string): string[] {
  const pk = TABLES[table];
  if (!pk) throw new Error(`Table not allowed in economy store: ${table}`);
  return pk;
}

function keyString(table: string, row: Row): string {
  return pkOf(table).map((c) => String(row[c])).join("\u0000");
}

class D1Tx implements EconomyTx {
  writes: D1PreparedStatement[] = [];
  private overlay = new Map<string, Row>();

  private db: D1Database;
  constructor(db: D1Database) { this.db = db; }

  private remember(table: string, row: Row): void {
    this.overlay.set(`${table}\u0000${keyString(table, row)}`, { ...row });
  }

  async get(table: string, key: Row): Promise<Row | null> {
    const cached = this.overlay.get(`${table}\u0000${keyString(table, key)}`);
    if (cached) return { ...cached };
    const cols = pkOf(table);
    const sql = `SELECT * FROM ${table} WHERE ${cols.map((c) => `${c} = ?`).join(" AND ")}`;
    const row = await this.db.prepare(sql).bind(...cols.map((c) => key[c])).first<Row>();
    return row ?? null;
  }

  async find(table: string, where: Row): Promise<Row[]> {
    pkOf(table);
    const entries = Object.entries(where);
    const sql = entries.length === 0
      ? `SELECT * FROM ${table}`
      : `SELECT * FROM ${table} WHERE ${entries.map(([c]) => `${c} = ?`).join(" AND ")}`;
    const { results } = await this.db.prepare(sql)
      .bind(...entries.map(([, v]) => v)).all<Row>();
    const merged = new Map<string, Row>();
    for (const row of results) merged.set(keyString(table, row), row);
    for (const [k, row] of this.overlay) {
      if (!k.startsWith(`${table}\u0000`)) continue;
      if (entries.every(([c, v]) => row[c] === v)) {
        merged.set(keyString(table, row), { ...row });
      }
    }
    return [...merged.values()];
  }

  async insert(table: string, row: Row): Promise<void> {
    pkOf(table);
    const cols = Object.keys(row);
    const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
    this.writes.push(this.db.prepare(sql).bind(...cols.map((c) => row[c])));
    this.remember(table, row);
  }

  async update(table: string, key: Row, patch: Row): Promise<void> {
    const cols = pkOf(table);
    const patchCols = Object.keys(patch).filter((c) => !cols.includes(c));
    if (patchCols.length > 0) {
      const sql = `UPDATE ${table} SET ${patchCols.map((c) => `${c} = ?`).join(", ")}`
        + ` WHERE ${cols.map((c) => `${c} = ?`).join(" AND ")}`;
      this.writes.push(this.db.prepare(sql)
        .bind(...patchCols.map((c) => patch[c]), ...cols.map((c) => key[c])));
    }
    const existing = await this.get(table, key);
    if (existing) this.remember(table, { ...existing, ...patch });
  }

  async upsert(table: string, key: Row, row: Row): Promise<void> {
    const existing = await this.get(table, key);
    if (existing) await this.update(table, key, row);
    else await this.insert(table, row);
  }
}

export class D1EconomyStore implements EconomyStore {
  private db: D1Database;
  constructor(db: D1Database) { this.db = db; }

  async transaction<T>(fn: (tx: EconomyTx) => Promise<T>): Promise<T> {
    const tx = new D1Tx(this.db);
    const result = await fn(tx);
    if (tx.writes.length > 0) await this.db.batch(tx.writes);
    return result;
  }

  async read<T>(fn: (tx: EconomyTx) => Promise<T>): Promise<T> {
    return fn(new D1Tx(this.db));
  }
}
