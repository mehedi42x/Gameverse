/**
 * TEST-ONLY in-memory store. Snapshot rollback on error simulates the
 * atomicity the production D1 batch adapter provides. Never use in prod.
 */
import type { EconomyStore, EconomyTx, Row } from "../src/economy.ts";

const PK: Record<string, string[]> = {
  users: ["id"], games: ["id"], gv_wallets: ["user_id"], gv_coin_ledger: ["id"],
  gv_coin_packages: ["id"], gv_payment_orders: ["id"], gv_payment_events: ["id"],
  gv_refunds: ["id"], gv_chargebacks: ["id"], game_economy_settings: ["game_id"],
  game_exchange_rate_history: ["id"], game_coin_packages: ["id"],
  game_wallets: ["user_id", "game_id"], game_coin_ledger: ["id"],
  game_shop_items: ["id"], game_purchase_orders: ["id"], game_purchase_events: ["id"],
  developer_earnings: ["developer_id"], developer_earnings_ledger: ["id"],
  developer_payout_accounts: ["id"], developer_payout_requests: ["id"],
  developer_payout_events: ["id"], economy_audit_logs: ["id"],
  economy_idempotency_keys: ["key"], economy_fraud_flags: ["id"],
  economy_reconciliation_records: ["id"],
};

export class FakeStore implements EconomyStore {
  tables = new Map<string, Map<string, Row>>();
  /** Test hook: throw when inserting into this table (rollback testing). */
  failOnInsertTable: string | null = null;

  private table(name: string): Map<string, Row> {
    if (!this.tables.has(name)) this.tables.set(name, new Map());
    return this.tables.get(name)!;
  }
  private key(name: string, row: Row): string {
    return (PK[name] ?? ["id"]).map((c) => String(row[c])).join("\u0000");
  }
  seed(table: string, row: Row): void {
    this.table(table).set(this.key(table, row), { ...row });
  }
  rows(table: string): Row[] {
    return [...this.table(table).values()].map((r) => ({ ...r }));
  }

  private tx(): EconomyTx {
    const self = this;
    return {
      async get(table, key) {
        const row = self.table(table).get(self.key(table, key));
        return row ? { ...row } : null;
      },
      async find(table, where) {
        return self.rows(table).filter((r) =>
          Object.entries(where).every(([c, v]) => r[c] === v));
      },
      async insert(table, row) {
        if (self.failOnInsertTable === table) throw new Error(`simulated failure inserting ${table}`);
        const k = self.key(table, row);
        if (self.table(table).has(k)) throw new Error(`duplicate key in ${table}`);
        // Unique idempotency keys on ledgers/orders, like the SQL schema.
        if (row.idempotency_key != null) {
          for (const existing of self.table(table).values()) {
            if (existing.idempotency_key === row.idempotency_key) {
              throw new Error(`duplicate idempotency_key in ${table}`);
            }
          }
        }
        self.table(table).set(k, { ...row });
      },
      async update(table, key, patch) {
        const k = self.key(table, key);
        const existing = self.table(table).get(k);
        if (existing) self.table(table).set(k, { ...existing, ...patch });
      },
      async upsert(table, key, row) {
        self.table(table).set(self.key(table, key), { ...row });
      },
    };
  }

  async transaction<T>(fn: (tx: EconomyTx) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.tables);
    try {
      return await fn(this.tx());
    } catch (e) {
      this.tables = snapshot;
      throw e;
    }
  }
  async read<T>(fn: (tx: EconomyTx) => Promise<T>): Promise<T> {
    return fn(this.tx());
  }
}
