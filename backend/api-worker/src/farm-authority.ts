/**
 * Server-authoritative farm state machine (design + pure increment).
 *
 * Today FarmVerse economy lives in the client cloud save
 * (`player_game_saves.save_json`), so a modified client can mint Farm
 * Coins. This module is the authoritative replacement core: a pure,
 * deterministic transition function the Worker can run against state it
 * loaded from D1 (`farm_state`, migration 0016), appending every accepted
 * action to `farm_ledger`. Wired behind GET/POST
 * /api/player/games/:id/farm/(state|action) in index.ts (load state ->
 * applyFarmAction -> persist state + ledger row in one batch). It does
 * NOT replace the existing save flow — the client save stays as-is.
 *
 * Authority rules enforced here:
 *  - Prices, growth times and yields come only from the server-side
 *    config (the published scene's farming block, re-validated by
 *    validateFarmConfig). The client sends intent only: action type,
 *    plot/crop ids, quantity. Client-supplied prices/balances/times in
 *    the action object are ignored — they are never read.
 *  - Growth uses server time (`serverNowMs`, injected): a crop is ready
 *    at plantedAtMs + growthSec*1000 by the server clock, so changing
 *    the phone clock cannot ripen crops.
 *  - Balance and inventory can never go negative; every debit is checked
 *    before it is applied and a rejected action changes nothing.
 *  - Every action carries an idempotency key. Replaying the same key
 *    with the same payload is a no-op success (`replayed: true`), so a
 *    retried request cannot double-plant / double-harvest / double-sell.
 *    The same key with a different payload is a conflict. In production
 *    the UNIQUE(user_id, game_id, idempotency_key) constraint on
 *    farm_ledger is the cross-isolate backstop for this in-state check.
 *
 * Locked plot groups (scene farming.plots[].group/groupPrice) are bought
 * with buy_plot_group at the scene price, in any order (matching the
 * client save flow, which lets the player tap any locked group; forcing
 * ascending order made purchases fail despite sufficient coins whenever
 * an earlier group had been unlocked save-side only). The purchase is
 * idempotent and ledgered like every other action — including a retry
 * under a fresh key for an already-owned group, which succeeds with no
 * charge — and only then do the group's plots become plantable.
 *
 * XP/level are server-modelled with the shipped client formula
 * level = 1 + floor(xp / 100); accepted plant/harvest/sell actions
 * grant +2 / +10 / +1-per-crop XP. Before this, server level never
 * moved from 1, so every crop with unlockLevel > 1 was permanently
 * crop_locked on server plots no matter how much the player farmed. Remote (lobby) farm sync exposes
 * a read-only public view of other members' crops/decorations — never
 * balance, inventory, daily progress or idempotency data.
 *
 * Plot lifecycle: empty --plant--> growing (unwatered) --water-->
 * growing (watered) --harvest, once server time >= readyAt--> empty,
 * yield added to inventory. Watering is required before harvest but does
 * not change readyAt (no client-influenceable growth acceleration); a
 * crop watered after readyAt can be harvested immediately.
 */
import { canonicalStringify, validateIdempotencyKey } from "./security-hardening.ts";

/** Per-land template cap (100 plots/land layouts fit with headroom). */
export const MAX_FARM_PLOTS = 1000;
export const MAX_FARM_CROPS = 50;
export const MAX_FARM_PRICE = 1_000_000_000;
export const MAX_FARM_STARTING_COINS = 100_000;
export const MAX_SELL_QUANTITY = 10_000;
/** Scene plot groups are numbered 0-99 (generic: e.g. 10 groups of 10). */
export const MAX_PLOT_GROUP = 99;
export const MAX_PLOT_GROUPS = MAX_PLOT_GROUP + 1;
/** Remote lobby sync caps: lobby capacity is at most 50, own excluded. */
export const MAX_REMOTE_FARM_MEMBERS = 49;
export const MAX_REMOTE_PLOTS_PER_MEMBER = MAX_FARM_PLOTS;
export const MAX_REMOTE_DECORATIONS_PER_MEMBER = 200;
/** In-state replay memory; farm_ledger's UNIQUE key covers older replays. */
export const MAX_PROCESSED_KEYS = 5_000;
/** XP/level: shipped formula level = 1 + floor(xp / XP_PER_LEVEL). */
export const XP_PER_LEVEL = 100;
export const XP_PLANT = 2;
export const XP_HARVEST = 10;
export const XP_PER_CROP_SOLD = 1;
/** XP saturates here instead of overflowing level/balance math. */
export const MAX_FARM_XP = 1_000_000_000;
export const MAX_FARM_LEVEL = 1 + Math.floor(MAX_FARM_XP / XP_PER_LEVEL);

/** Level for an XP total (client farmLevel formula, server-enforced). */
export function farmLevelForXp(xp: unknown): number {
  const n = typeof xp === "number" && Number.isFinite(xp)
    ? Math.min(MAX_FARM_XP, Math.max(0, Math.floor(xp))) : 0;
  return 1 + Math.floor(n / XP_PER_LEVEL);
}

export interface FarmCropDef {
  id: string;
  seedPrice: number;
  sellPrice: number;
  growthSec: number;
  yield: number;
  unlockLevel?: number;
}

export interface FarmPlotGroup {
  /** Scene group number (0-99); any unowned group may be bought. */
  group: number;
  /** Whole-group price in farm coins, from the scene only. */
  price: number;
  plotIds: string[];
}

export interface FarmConfig {
  crops: FarmCropDef[];
  /** Unlocked starter plots (always owned). */
  plotIds: string[];
  startingCoins: number;
  /**
   * Locked, purchasable plot groups from the scene (optional:
   * hand-built configs and scenes without locked groups omit it).
   */
  plotGroups?: FarmPlotGroup[];
}

export type FarmPlotState =
  | { status: "empty" }
  | {
      status: "growing";
      cropId: string;
      plantedAtMs: number;
      readyAtMs: number;
      wateredAtMs: number | null;
    };

export interface FarmState {
  balance: number;
  /** Derived from xp (kept in sync on every accepted action). */
  level: number;
  /**
   * Server XP total (optional for back-compat: state_json written
   * before XP was server-modelled has no `xp`; its stored level is
   * honoured by seeding xp = (level - 1) * XP_PER_LEVEL, so no
   * existing player loses levels when XP modelling turns on).
   */
  xp?: number;
  plots: Record<string, FarmPlotState>;
  inventory: Record<string, number>;
  /** idempotency key -> canonical payload fingerprint of the accepted action */
  processed: Record<string, string>;
  /**
   * Daily-task progress for one UTC date (optional: state_json written
   * before daily tasks existed has no `daily` and still parses/validates;
   * it is created on the first counted action). Counters only ever move
   * through accepted plant/water/harvest/sell actions at server time.
   */
  daily?: FarmDailyProgress;
  /** Decorations owned/placed (optional, same back-compat rule). */
  decorations?: FarmDecorations;
  /**
   * Purchased plot-group numbers (optional, same back-compat rule).
   * A set, in any purchase order; numbers no longer present in the
   * current scene config are preserved (they unlock nothing until a
   * scene reintroduces them) rather than bricking the farm after a
   * layout change.
   */
  unlockedGroups?: number[];
}

export interface FarmDailyProgress {
  /** UTC date, YYYY-MM-DD (server clock). */
  date: string;
  planted: Record<string, number>;
  watered: number;
  harvested: Record<string, number>;
  sold: Record<string, number>;
  /** Task ids already claimed for `date` (claim is idempotent). */
  claimed: string[];
}

export interface FarmPlacedDecoration {
  instanceId: string;
  decorationId: string;
  x: number;
  y: number;
  rotation: 0 | 90 | 180 | 270;
}

export interface FarmDecorations {
  /** decorationId -> copies owned (bought at server catalog prices). */
  owned: Record<string, number>;
  placed: FarmPlacedDecoration[];
}

export type FarmAction =
  | { type: "plant"; plotId: string; cropId: string; idempotencyKey: string }
  | { type: "water"; plotId: string; idempotencyKey: string }
  | { type: "harvest"; plotId: string; idempotencyKey: string }
  | { type: "sell"; cropId: string; quantity: number; idempotencyKey: string }
  | { type: "claim_daily_task"; taskId: string; idempotencyKey: string }
  | { type: "buy_decoration"; decorationId: string; idempotencyKey: string }
  | { type: "place_decoration"; decorationId: string; instanceId: string;
      x: number; y: number; rotation?: number; idempotencyKey: string }
  | { type: "remove_decoration"; instanceId: string; idempotencyKey: string }
  | { type: "buy_plot_group"; group: number; idempotencyKey: string };

export type FarmRejectCode =
  | "invalid_config" | "invalid_state" | "invalid_action"
  | "unknown_plot" | "unknown_crop" | "plot_occupied" | "plot_empty"
  | "already_watered" | "not_watered" | "not_ready" | "crop_locked"
  | "insufficient_balance" | "insufficient_inventory"
  | "idempotency_conflict"
  | "task_not_found" | "task_not_complete" | "already_claimed"
  | "unknown_decoration" | "decoration_not_owned"
  | "placement_out_of_bounds" | "placement_occupied"
  | "duplicate_instance" | "instance_not_found"
  // plot_group_owned/locked retained for client compat; buy_plot_group
  // no longer emits them (any-order + owned-is-success, see below).
  | "unknown_plot_group" | "plot_group_owned" | "plot_group_locked"
  | "plot_locked";

export type FarmApplyResult =
  | {
      ok: true;
      replayed: boolean;
      state: FarmState;
      /** Server XP total / derived level after this action. */
      xp: number;
      level: number;
      /** Signed balance change of this action (0 for water/harvest/replay). */
      delta: number;
      balanceAfter: number;
      /** Ledger-ready description of what happened. */
      event: {
        action: FarmAction["type"];
        plotId: string | null;
        cropId: string | null;
        quantity: number;
        idempotencyKey: string;
      };
    }
  | { ok: false; code: FarmRejectCode; reason: string; readyAtMs?: number };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isIntIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isId = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= 64;

/**
 * Effective server XP for a state. New state carries `xp`; legacy
 * state (pre-XP-modelling) only has `level`, honoured by seeding the
 * minimum XP for that level so nobody is demoted. Defensive against
 * corrupt JSON (public views run before strict validation).
 */
export function farmXp(state: FarmState): number {
  const stored = state && isIntIn(state.xp, 0, MAX_FARM_XP) ? state.xp : 0;
  const level = state && isIntIn(state.level, 1, MAX_FARM_LEVEL)
    ? state.level : 1;
  // Never demote: a stored level above what xp implies (legacy row,
  // or xp written before level sync existed) seeds the minimum XP
  // for that level; xp above the stored level wins the other way.
  return Math.min(MAX_FARM_XP,
    Math.max(stored, (level - 1) * XP_PER_LEVEL));
}

/** Effective server level: always derived from XP, never stored-trusted. */
export function farmLevel(state: FarmState): number {
  return farmLevelForXp(farmXp(state));
}

/** Sync a (cloned) state's xp+level pair; returns the XP total. */
function normalizeXp(state: FarmState): number {
  state.xp = farmXp(state);
  state.level = farmLevelForXp(state.xp);
  return state.xp;
}

/** Grant XP (saturating) and re-derive level in place on a clone. */
function grantXp(state: FarmState, amount: number): void {
  state.xp = Math.min(MAX_FARM_XP, farmXp(state) + Math.max(0, amount));
  state.level = farmLevelForXp(state.xp);
}

/** Group number from an action/scene value: integer or numeric string. */
export function farmGroupNumber(v: unknown): number | null {
  if (isIntIn(v, 0, MAX_PLOT_GROUP)) return v;
  if (typeof v === "string" && /^\d{1,3}$/.test(v.trim())) {
    const n = Number(v.trim());
    if (isIntIn(n, 0, MAX_PLOT_GROUP)) return n;
  }
  return null;
}

/**
 * Validate a price table / farm config (mirrors the scene.farming bounds
 * in index.ts validateSceneFarming, so a published scene's farming block
 * can be adapted into a FarmConfig without loosening any limit).
 * Returns a list of problems; empty means valid.
 */
export function validateFarmConfig(config: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(config)) return ["farm config must be an object"];
  if (!isIntIn(config.startingCoins, 0, MAX_FARM_STARTING_COINS)) {
    problems.push(`startingCoins must be an integer 0-${MAX_FARM_STARTING_COINS}`);
  }
  // Starter plots may be empty when every plot is in a purchasable
  // group (buy-first layouts); at least one plot overall is required
  // (checked after plotGroups below).
  if (!Array.isArray(config.plotIds)
    || config.plotIds.length > MAX_FARM_PLOTS) {
    problems.push(`plotIds must be an array of 0-${MAX_FARM_PLOTS} plot ids`);
  } else {
    const seen = new Set<string>();
    for (const id of config.plotIds) {
      if (!isId(id)) problems.push("every plot id must be a string of 1-64 characters");
      else if (seen.has(id)) problems.push(`duplicate plot id: ${id}`);
      else seen.add(id);
    }
  }
  if (config.plotGroups !== undefined) {
    if (!Array.isArray(config.plotGroups)
      || config.plotGroups.length > MAX_PLOT_GROUPS) {
      problems.push(
        `plotGroups must be an array of at most ${MAX_PLOT_GROUPS} groups`);
    } else {
      const seenGroups = new Set<number>();
      const seenPlots = new Set<string>(
        Array.isArray(config.plotIds)
          ? config.plotIds.filter((id): id is string => typeof id === "string")
          : []);
      let totalPlots = seenPlots.size;
      for (const [i, raw] of config.plotGroups.entries()) {
        const at = `plotGroups[${i}]`;
        if (!isRecord(raw)) { problems.push(`${at} must be an object`); continue; }
        if (!isIntIn(raw.group, 0, MAX_PLOT_GROUP)) {
          problems.push(`${at}.group must be an integer 0-${MAX_PLOT_GROUP}`);
        } else if (seenGroups.has(raw.group)) {
          problems.push(`duplicate plot group: ${raw.group}`);
        } else seenGroups.add(raw.group);
        if (!isIntIn(raw.price, 0, MAX_FARM_PRICE)) {
          problems.push(`${at}.price must be an integer 0-${MAX_FARM_PRICE}`);
        }
        if (!Array.isArray(raw.plotIds) || raw.plotIds.length < 1
          || raw.plotIds.length > MAX_FARM_PLOTS) {
          problems.push(
            `${at}.plotIds must be an array of 1-${MAX_FARM_PLOTS} plot ids`);
          continue;
        }
        totalPlots += raw.plotIds.length;
        for (const id of raw.plotIds) {
          if (!isId(id)) {
            problems.push("every plot id must be a string of 1-64 characters");
          } else if (seenPlots.has(id)) {
            problems.push(`plot id in more than one group: ${id}`);
          } else seenPlots.add(id);
        }
      }
      if (totalPlots > MAX_FARM_PLOTS) {
        problems.push(
          `starter + group plots must total at most ${MAX_FARM_PLOTS}`);
      }
      if (totalPlots < 1) {
        problems.push("plotIds/plotGroups must contain at least one plot");
      }
    }
  } else if (Array.isArray(config.plotIds) && config.plotIds.length < 1) {
    problems.push("plotIds/plotGroups must contain at least one plot");
  }
  if (!Array.isArray(config.crops) || config.crops.length < 1
    || config.crops.length > MAX_FARM_CROPS) {
    problems.push(`crops must be an array of 1-${MAX_FARM_CROPS} crops`);
    return problems;
  }
  const cropIds = new Set<string>();
  for (const [i, raw] of config.crops.entries()) {
    const at = `crops[${i}]`;
    if (!isRecord(raw)) { problems.push(`${at} must be an object`); continue; }
    if (!isId(raw.id)) problems.push(`${at}.id must be a string of 1-64 characters`);
    else if (cropIds.has(raw.id)) problems.push(`duplicate crop id: ${raw.id}`);
    else cropIds.add(raw.id);
    for (const price of ["seedPrice", "sellPrice"] as const) {
      if (!isIntIn(raw[price], 0, MAX_FARM_PRICE)) {
        problems.push(`${at}.${price} must be an integer 0-${MAX_FARM_PRICE}`);
      }
    }
    if (typeof raw.growthSec !== "number" || !Number.isFinite(raw.growthSec)
      || raw.growthSec < 1 || raw.growthSec > 604_800) {
      problems.push(`${at}.growthSec must be a finite number between 1 and 604800`);
    }
    if (!isIntIn(raw.yield, 1, 100)) {
      problems.push(`${at}.yield must be an integer between 1 and 100`);
    }
    if (raw.unlockLevel !== undefined && !isIntIn(raw.unlockLevel, 1, 99)) {
      problems.push(`${at}.unlockLevel must be an integer between 1 and 99`);
    }
    // A single harvest must stay far inside safe-integer money math.
    if (typeof raw.sellPrice === "number" && typeof raw.yield === "number"
      && raw.sellPrice * raw.yield > MAX_FARM_PRICE * 100) {
      problems.push(`${at} sellPrice*yield is unreasonably large`);
    }
  }
  return problems;
}

/**
 * Config plot groups, sorted ascending. Defensive (tolerant of a
 * hand-built/corrupt config) because state/public views use it before
 * strict validation runs; validateFarmConfig remains the strict gate.
 */
export function farmPlotGroups(config: FarmConfig): FarmPlotGroup[] {
  if (!config || !Array.isArray(config.plotGroups)) return [];
  return config.plotGroups
    .filter((g) => isRecord(g) && isIntIn(g.group, 0, MAX_PLOT_GROUP)
      && isIntIn(g.price, 0, MAX_FARM_PRICE) && Array.isArray(g.plotIds))
    .map((g) => ({
      group: g.group, price: g.price,
      plotIds: g.plotIds.filter(isId),
    }))
    .filter((g) => g.plotIds.length > 0)
    .sort((a, b) => a.group - b.group);
}

/** Purchased group numbers from state (defensive against corrupt JSON). */
export function unlockedPlotGroups(state: FarmState): number[] {
  if (!state || !Array.isArray(state.unlockedGroups)) return [];
  return [...new Set(state.unlockedGroups
    .filter((g) => isIntIn(g, 0, MAX_PLOT_GROUP)))].sort((a, b) => a - b);
}

/** Plots the player may use: starter plots + purchased groups' plots. */
export function ownedPlotIds(state: FarmState, config: FarmConfig): string[] {
  const unlocked = new Set(unlockedPlotGroups(state));
  const ids = [...(Array.isArray(config?.plotIds) ? config.plotIds : [])];
  for (const g of farmPlotGroups(config)) {
    if (unlocked.has(g.group)) ids.push(...g.plotIds);
  }
  return [...new Set(ids)];
}

/**
 * Layout migration: stored crops on plots the current scene no
 * longer owns (e.g. north starter plots relocked by the one-side
 * unlock layout) move to empty owned plots with plantedAt/readyAt/
 * watered intact; empty unknown plots drop. If no owned plot is
 * free the crop stays put (validation then reports it honestly)
 * rather than being deleted.
 */
export function migrateFarmStatePlots(
  state: FarmState, config: FarmConfig,
): FarmState {
  if (!state || typeof state !== "object" || !isRecord(state.plots)) {
    return state;
  }
  const owned = ownedPlotIds(state, config);
  const ownedSet = new Set(owned);
  const unknown = Object.keys(state.plots).filter((id) => !ownedSet.has(id));
  if (!unknown.length) return state;
  const next = cloneState(state);
  const homes = owned.filter((id) => {
    const pl = next.plots[id];
    return !pl || pl.status === "empty";
  });
  for (const id of unknown) {
    const plot = next.plots[id];
    if (plot && plot.status !== "empty" && homes.length) {
      next.plots[homes.shift() as string] = plot;
      delete next.plots[id];
    } else if (!plot || plot.status === "empty") {
      delete next.plots[id];
    }
  }
  return next;
}

/**
 * Plot-group catalog view with ownership flags. Any unowned group is
 * purchasable (no forced order); `affordable` compares the scene
 * price against the SERVER balance — the only balance buy_plot_group
 * can spend — so clients can gate the buy prompt honestly instead of
 * promising a purchase the server will reject.
 */
export function publicPlotGroups(state: FarmState, config: FarmConfig) {
  const unlocked = new Set(unlockedPlotGroups(state));
  const balance = state && isIntIn(state.balance, 0, Number.MAX_SAFE_INTEGER)
    ? state.balance : 0;
  return farmPlotGroups(config).map((g) => ({
    group: g.group,
    price: g.price,
    plotIds: [...g.plotIds],
    owned: unlocked.has(g.group),
    purchasable: !unlocked.has(g.group),
    affordable: balance >= g.price,
  }));
}

/** Validate persisted state before trusting it (corrupt/tampered rows). */
export function validateFarmState(state: unknown, config: FarmConfig): string[] {
  const problems: string[] = [];
  if (!isRecord(state)) return ["farm state must be an object"];
  if (!isIntIn(state.balance, 0, Number.MAX_SAFE_INTEGER)) {
    problems.push("balance must be a non-negative integer");
  }
  if (!isIntIn(state.level, 1, MAX_FARM_LEVEL)) {
    problems.push(`level must be an integer 1-${MAX_FARM_LEVEL}`);
  }
  // xp is optional (legacy rows); when present it is authoritative and
  // level is re-derived from it, so a stale stored level is not fatal.
  if (state.xp !== undefined && !isIntIn(state.xp, 0, MAX_FARM_XP)) {
    problems.push(`xp must be an integer 0-${MAX_FARM_XP}`);
  }
  if (!isRecord(state.plots)) problems.push("plots must be an object");
  else {
    const cropIds = new Set(config.crops.map((c) => c.id));
    // Only starter + purchased-group plots may exist in state; a crop
    // on an unpurchased group's plot is tampered state, not a farm.
    const owned = new Set(ownedPlotIds(state as unknown as FarmState, config));
    for (const [plotId, plot] of Object.entries(state.plots)) {
      if (!owned.has(plotId)) {
        problems.push(`unknown plot in state: ${plotId}`);
        continue;
      }
      if (!isRecord(plot)) { problems.push(`plot ${plotId} must be an object`); continue; }
      if (plot.status === "empty") continue;
      if (plot.status !== "growing" || !isId(plot.cropId) || !cropIds.has(plot.cropId)
        || typeof plot.plantedAtMs !== "number" || !Number.isFinite(plot.plantedAtMs)
        || typeof plot.readyAtMs !== "number" || !Number.isFinite(plot.readyAtMs)
        || plot.readyAtMs < plot.plantedAtMs
        || !(plot.wateredAtMs === null
          || (typeof plot.wateredAtMs === "number" && Number.isFinite(plot.wateredAtMs)))) {
        problems.push(`plot ${plotId} has an invalid growing state`);
      }
    }
  }
  if (!isRecord(state.inventory)) problems.push("inventory must be an object");
  else {
    for (const [cropId, qty] of Object.entries(state.inventory)) {
      if (!isIntIn(qty, 0, Number.MAX_SAFE_INTEGER)) {
        problems.push(`inventory.${cropId} must be a non-negative integer`);
      }
    }
  }
  if (!isRecord(state.processed)) problems.push("processed must be an object");
  else if (Object.values(state.processed).some((v) => typeof v !== "string")) {
    problems.push("processed values must be fingerprint strings");
  }
  // Optional fields (absent in pre-daily-task state_json): validate only
  // when present, so old rows keep parsing unchanged.
  if (state.unlockedGroups !== undefined) {
    const raw = state.unlockedGroups;
    // Any purchase order is valid, and group numbers absent from the
    // current scene (layout renumbering) are preserved, not fatal:
    // they simply unlock nothing in this config. Only shape errors
    // (non-integers, duplicates, absurd length) are corrupt state.
    if (!Array.isArray(raw) || raw.length > MAX_PLOT_GROUPS
      || raw.some((g) => !isIntIn(g, 0, MAX_PLOT_GROUP))
      || new Set(raw).size !== raw.length) {
      problems.push("unlockedGroups is invalid");
    }
  }
  if (state.daily !== undefined) {
    const d = state.daily;
    const counterMap = (v: unknown) => isRecord(v)
      && Object.values(v).every((n) => isIntIn(n, 0, 1_000_000));
    if (!isRecord(d)
      || typeof d.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)
      || !counterMap(d.planted) || !counterMap(d.harvested)
      || !counterMap(d.sold) || !isIntIn(d.watered, 0, 1_000_000)
      || !Array.isArray(d.claimed) || d.claimed.length > MAX_DAILY_TASKS
      || d.claimed.some((t) => typeof t !== "string" || t.length > 128)) {
      problems.push("daily progress is invalid");
    }
  }
  if (state.decorations !== undefined) {
    const dec = state.decorations;
    if (!isRecord(dec) || !isRecord(dec.owned)
      || Object.entries(dec.owned).some(([id, n]) =>
        !FARM_DECORATION_IDS.has(id) || !isIntIn(n, 0, MAX_DECORATION_OWNED))
      || !Array.isArray(dec.placed)
      || dec.placed.length > MAX_PLACED_DECORATIONS
      || dec.placed.some((pl) => !isRecord(pl) || !isId(pl.instanceId)
        || typeof pl.decorationId !== "string"
        || !FARM_DECORATION_IDS.has(pl.decorationId)
        || !isIntIn(pl.x, DECOR_BOUNDS.minX, DECOR_BOUNDS.maxX)
        || !isIntIn(pl.y, DECOR_BOUNDS.minY, DECOR_BOUNDS.maxY)
        || ![0, 90, 180, 270].includes(pl.rotation as number))) {
      problems.push("decorations are invalid");
    } else {
      const instances = new Set<string>();
      const cells = new Set<string>();
      for (const pl of dec.placed as FarmPlacedDecoration[]) {
        if (instances.has(pl.instanceId)) {
          problems.push(`duplicate decoration instance: ${pl.instanceId}`);
        }
        instances.add(pl.instanceId);
        const cell = `${pl.x},${pl.y}`;
        if (cells.has(cell)) problems.push(`decorations overlap at ${cell}`);
        cells.add(cell);
      }
      // Placed copies can never exceed owned copies.
      const placedCounts: Record<string, number> = {};
      for (const pl of dec.placed as FarmPlacedDecoration[]) {
        placedCounts[pl.decorationId] =
          (placedCounts[pl.decorationId] ?? 0) + 1;
      }
      for (const [id, n] of Object.entries(placedCounts)) {
        if (n > ((dec.owned as Record<string, number>)[id] ?? 0)) {
          problems.push(`more ${id} placed than owned`);
        }
      }
    }
  }
  return problems;
}

export function initialFarmState(config: FarmConfig): FarmState {
  const problems = validateFarmConfig(config);
  if (problems.length) throw new Error(`invalid farm config: ${problems[0]}`);
  return {
    balance: config.startingCoins,
    level: 1,
    xp: 0,
    plots: Object.fromEntries(config.plotIds.map((id) => [id, { status: "empty" as const }])),
    inventory: {},
    processed: {},
  };
}

/** Derived, server-time plot view for display (never stored). */
export function farmPlotStatus(
  plot: FarmPlotState,
  serverNowMs: number,
): { status: "empty" | "growing" | "ready"; needsWater: boolean; remainingMs: number } {
  if (plot.status === "empty") {
    return { status: "empty", needsWater: false, remainingMs: 0 };
  }
  const remainingMs = Math.max(0, plot.readyAtMs - serverNowMs);
  return {
    status: remainingMs === 0 ? "ready" : "growing",
    needsWater: plot.wateredAtMs === null,
    remainingMs,
  };
}

function cloneState(state: FarmState): FarmState {
  // Every cloned (i.e. every persisted) state carries a synced
  // xp+level pair, migrating legacy level-only rows on first write.
  const xp = farmXp(state);
  return {
    balance: state.balance,
    level: farmLevelForXp(xp),
    xp,
    plots: Object.fromEntries(
      Object.entries(state.plots).map(([id, p]) => [id, { ...p }]),
    ),
    inventory: { ...state.inventory },
    processed: { ...state.processed },
    ...(state.daily ? { daily: {
      date: state.daily.date,
      planted: { ...state.daily.planted },
      watered: state.daily.watered,
      harvested: { ...state.daily.harvested },
      sold: { ...state.daily.sold },
      claimed: [...state.daily.claimed],
    } } : {}),
    ...(state.decorations ? { decorations: {
      owned: { ...state.decorations.owned },
      placed: state.decorations.placed.map((pl) => ({ ...pl })),
    } } : {}),
    ...(state.unlockedGroups
      ? { unlockedGroups: [...state.unlockedGroups] } : {}),
  };
}

/** UTC YYYY-MM-DD for a server timestamp (daily tasks reset at UTC midnight). */
export function farmUtcDate(serverNowMs: number): string {
  return new Date(serverNowMs).toISOString().slice(0, 10);
}

function freshDaily(date: string): FarmDailyProgress {
  return { date, planted: {}, watered: 0, harvested: {}, sold: {},
    claimed: [] };
}

/** Today's progress, rolling over (resetting) a previous day's counters. */
function rollDaily(state: FarmState, serverNowMs: number): FarmDailyProgress {
  const today = farmUtcDate(serverNowMs);
  if (!state.daily || state.daily.date !== today) {
    state.daily = freshDaily(today);
  }
  return state.daily;
}

const reject = (code: FarmRejectCode, reason: string, readyAtMs?: number): FarmApplyResult =>
  ({ ok: false, code, reason, ...(readyAtMs !== undefined ? { readyAtMs } : {}) });

/**
 * Apply one client intent to authoritative state at server time.
 * Pure: the input state is never mutated; a rejected action returns no
 * state and the caller persists nothing. An accepted action returns the
 * new state plus a ledger-ready event — persist both atomically.
 */
export function applyFarmAction(
  state: FarmState,
  config: FarmConfig,
  action: unknown,
  serverNowMs: number,
): FarmApplyResult {
  const configProblems = validateFarmConfig(config);
  if (configProblems.length) {
    return reject("invalid_config", configProblems[0]);
  }
  const stateProblems = validateFarmState(state, config);
  if (stateProblems.length) return reject("invalid_state", stateProblems[0]);
  if (!Number.isFinite(serverNowMs) || serverNowMs < 0) {
    return reject("invalid_action", "server time is invalid");
  }
  if (!isRecord(action)
    || !["plant", "water", "harvest", "sell"].includes(action.type as string)) {
    return reject("invalid_action", "action.type must be plant, water, harvest or sell");
  }
  const keyError = validateIdempotencyKey(action.idempotencyKey);
  if (keyError) return reject("invalid_action", keyError);
  const key = action.idempotencyKey as string;

  // Fingerprint only the intent fields we honour; extra client fields
  // (prices, balances, timestamps) are ignored everywhere, including here.
  const intent: Record<string, unknown> = { type: action.type };
  if (action.type === "sell") {
    intent.cropId = action.cropId;
    intent.quantity = action.quantity;
  } else {
    intent.plotId = action.plotId;
    if (action.type === "plant") intent.cropId = action.cropId;
  }
  let fingerprint: string;
  try {
    fingerprint = canonicalStringify(intent);
  } catch {
    return reject("invalid_action", "action payload is not fingerprintable");
  }
  const prior = state.processed[key];
  if (prior !== undefined) {
    if (prior === fingerprint) {
      const replayState = cloneState(state);
      return {
        ok: true, replayed: true, state: replayState, delta: 0,
        xp: replayState.xp ?? 0, level: replayState.level,
        balanceAfter: state.balance,
        event: {
          action: action.type as FarmAction["type"],
          plotId: typeof intent.plotId === "string" ? intent.plotId : null,
          cropId: typeof intent.cropId === "string" ? intent.cropId : null,
          quantity: typeof intent.quantity === "number" ? intent.quantity : 0,
          idempotencyKey: key,
        },
      };
    }
    return reject("idempotency_conflict",
      "Idempotency key already used with a different payload");
  }

  const crops = new Map(config.crops.map((c) => [c.id, c]));
  const next = cloneState(state);
  let delta = 0;
  let eventCropId: string | null = null;
  let eventQuantity = 0;

  if (action.type === "sell") {
    if (!isId(action.cropId)) return reject("invalid_action", "cropId is required");
    const crop = crops.get(action.cropId);
    if (!crop) return reject("unknown_crop", `unknown crop: ${action.cropId}`);
    if (!isIntIn(action.quantity, 1, MAX_SELL_QUANTITY)) {
      return reject("invalid_action",
        `quantity must be an integer 1-${MAX_SELL_QUANTITY}`);
    }
    const owned = next.inventory[crop.id] ?? 0;
    if (owned < action.quantity) {
      return reject("insufficient_inventory",
        `only ${owned} of ${crop.id} in inventory`);
    }
    delta = crop.sellPrice * action.quantity;
    if (next.balance + delta > Number.MAX_SAFE_INTEGER) {
      return reject("invalid_action", "balance would overflow");
    }
    next.inventory[crop.id] = owned - action.quantity;
    if (next.inventory[crop.id] === 0) delete next.inventory[crop.id];
    next.balance += delta;
    grantXp(next, XP_PER_CROP_SOLD * action.quantity);
    eventCropId = crop.id;
    eventQuantity = action.quantity;
  } else {
    if (!isId(action.plotId)) return reject("invalid_action", "plotId is required");
    if (!ownedPlotIds(state, config).includes(action.plotId)) {
      const lockedGroup = farmPlotGroups(config)
        .find((g) => g.plotIds.includes(action.plotId as string));
      if (lockedGroup) {
        return reject("plot_locked",
          `plot ${action.plotId} is in locked group ${lockedGroup.group}`
          + ` (price ${lockedGroup.price}); buy the group first`);
      }
      return reject("unknown_plot", `unknown plot: ${action.plotId}`);
    }
    const plot = next.plots[action.plotId] ?? { status: "empty" as const };

    if (action.type === "plant") {
      if (!isId(action.cropId)) return reject("invalid_action", "cropId is required");
      const crop = crops.get(action.cropId);
      if (!crop) return reject("unknown_crop", `unknown crop: ${action.cropId}`);
      if (plot.status !== "empty") {
        return reject("plot_occupied", `plot ${action.plotId} is already growing`);
      }
      if ((crop.unlockLevel ?? 1) > next.level) {
        return reject("crop_locked",
          `${crop.id} unlocks at level ${crop.unlockLevel ?? 1}`
          + ` (server level ${next.level}, xp ${next.xp ?? 0})`);
      }
      if (next.balance < crop.seedPrice) {
        return reject("insufficient_balance",
          `seed costs ${crop.seedPrice}, balance is ${next.balance}`);
      }
      next.balance -= crop.seedPrice;
      delta = -crop.seedPrice;
      grantXp(next, XP_PLANT);
      next.plots[action.plotId] = {
        status: "growing",
        cropId: crop.id,
        plantedAtMs: serverNowMs,
        readyAtMs: serverNowMs + crop.growthSec * 1000,
        wateredAtMs: null,
      };
      eventCropId = crop.id;
      eventQuantity = 1;
    } else if (action.type === "water") {
      if (plot.status === "empty") {
        return reject("plot_empty", `plot ${action.plotId} has nothing to water`);
      }
      if (plot.wateredAtMs !== null) {
        return reject("already_watered", `plot ${action.plotId} is already watered`);
      }
      next.plots[action.plotId] = { ...plot, wateredAtMs: serverNowMs };
      eventCropId = plot.cropId;
    } else { // harvest
      if (plot.status === "empty") {
        return reject("plot_empty", `plot ${action.plotId} has nothing to harvest`);
      }
      if (plot.wateredAtMs === null) {
        return reject("not_watered", `plot ${action.plotId} must be watered first`);
      }
      if (serverNowMs < plot.readyAtMs) {
        return reject("not_ready",
          `crop is ready at server time ${plot.readyAtMs}`, plot.readyAtMs);
      }
      const crop = crops.get(plot.cropId);
      if (!crop) return reject("unknown_crop", `unknown crop: ${plot.cropId}`);
      next.inventory[crop.id] = (next.inventory[crop.id] ?? 0) + crop.yield;
      next.plots[action.plotId] = { status: "empty" };
      grantXp(next, XP_HARVEST);
      eventCropId = crop.id;
      eventQuantity = crop.yield;
    }
  }

  // Invariant backstop: no path above may drive money/inventory negative.
  if (next.balance < 0
    || Object.values(next.inventory).some((q) => q < 0)) {
    return reject("invalid_state", "transition would make a balance negative");
  }

  // Daily-task progress: only accepted actions count, at server time;
  // a new UTC date resets yesterday's counters/claims. Replays return
  // earlier and never double-count.
  const daily = rollDaily(next, serverNowMs);
  if (action.type === "plant" && eventCropId) {
    daily.planted[eventCropId] = (daily.planted[eventCropId] ?? 0) + 1;
  } else if (action.type === "water") {
    daily.watered += 1;
  } else if (action.type === "harvest" && eventCropId) {
    daily.harvested[eventCropId] =
      (daily.harvested[eventCropId] ?? 0) + eventQuantity;
  } else if (action.type === "sell" && eventCropId) {
    daily.sold[eventCropId] = (daily.sold[eventCropId] ?? 0) + eventQuantity;
  }

  next.processed[key] = fingerprint;
  const keys = Object.keys(next.processed);
  if (keys.length > MAX_PROCESSED_KEYS) {
    // Oldest-first prune; farm_ledger UNIQUE(user, game, key) still
    // rejects a replay of a pruned key at insert time.
    for (const old of keys.slice(0, keys.length - MAX_PROCESSED_KEYS)) {
      delete next.processed[old];
    }
  }

  normalizeXp(next);
  return {
    ok: true,
    replayed: false,
    state: next,
    xp: next.xp ?? 0,
    level: next.level,
    delta,
    balanceAfter: next.balance,
    event: {
      action: action.type as FarmAction["type"],
      plotId: action.type === "sell" ? null : (action.plotId as string),
      cropId: eventCropId,
      quantity: eventQuantity,
      idempotencyKey: key,
    },
  };
}

// ---------------------------------------------------------------------------
// Published-scene config extraction (endpoint wiring).
// Config comes ONLY from the published scene's farming block — never from
// the client. Scene plot/crop ids may be strings or integers (scene
// validator allows both); they are normalised to strings here, so clients
// must send the string form in actions.
// Multiplayer lands: a scene may replicate the farm template across
// `land` 0..N-1 (FarmVerse: 6 lands x 60 plots). Per-user authoritative
// state is the player's OWN farm, so only the lowest-numbered land's
// plots are taken as the canonical template; other lands are other
// players' copies (100 plots/land in groups of 10 is just data here:
// group size/count/prices all come from the scene). Locked plots
// become purchasable plotGroups at a scene-derived price: catalog
// farming.plotGroups price, else the group's positive groupPrice
// (repeated on any subset of member plots), else per-plot prices
// (identical on every plot = whole-group price; differing = summed).
// Locked plots with no group become one-plot groups at their scene
// price. Groups with genuinely conflicting prices, or no price at
// all, are excluded entirely (never sold at a guessed price, never
// free). Land-slot assignment remains a lobby concern.
// ---------------------------------------------------------------------------

export interface ExtractedFarmConfig {
  config: FarmConfig;
  currencyName: string;
}

export type FarmConfigExtraction =
  | { ok: true; extracted: ExtractedFarmConfig }
  | { ok: false; code: "farming_disabled" | "invalid_config"; reason: string };

const sceneId = (v: unknown): string | null =>
  (typeof v === "string" && v.length >= 1 && v.length <= 64) ? v
    : (typeof v === "number" && Number.isInteger(v)) ? String(v)
    : null;

/** Extract a FarmConfig from a published scene (object or scene_json). */
export function extractFarmConfig(scene: unknown): FarmConfigExtraction {
  let root: unknown = scene;
  if (typeof scene === "string") {
    try { root = JSON.parse(scene); } catch {
      return { ok: false, code: "invalid_config",
        reason: "published scene is not valid JSON" };
    }
  }
  const farming = isRecord(root) ? root.farming : undefined;
  if (!isRecord(farming) || farming.enabled !== true) {
    return { ok: false, code: "farming_disabled",
      reason: "Farming is not enabled for this game" };
  }
  if (!Array.isArray(farming.plots) || !Array.isArray(farming.crops)) {
    return { ok: false, code: "invalid_config",
      reason: "scene.farming.plots and scene.farming.crops must be arrays" };
  }
  const plots = farming.plots.filter(isRecord);
  // Optional scene catalog: farming.plotGroups (or .groups) may carry
  // the group price and/or member plot ids when plots themselves only
  // say locked:true. Prices still come only from the published scene.
  const catalogPrice = new Map<number, number>();
  const catalogConflict = new Set<number>();
  const catalogPlotGroup = new Map<string, number>();
  const catalogRaw = Array.isArray(farming.plotGroups) ? farming.plotGroups
    : Array.isArray(farming.groups) ? farming.groups : [];
  for (const raw of catalogRaw) {
    if (!isRecord(raw)) continue;
    const group = farmGroupNumber(raw.group ?? raw.id);
    if (group === null) continue;
    const price = raw.groupPrice ?? raw.price;
    if (isIntIn(price, 0, MAX_FARM_PRICE)) {
      const prior = catalogPrice.get(group);
      if (prior !== undefined && prior !== price) {
        catalogConflict.add(group);
      } else catalogPrice.set(group, price);
    } else if (price !== undefined) catalogConflict.add(group);
    if (Array.isArray(raw.plotIds)) {
      for (const pid of raw.plotIds) {
        const id = sceneId(pid);
        if (id !== null && !catalogPlotGroup.has(id)) {
          catalogPlotGroup.set(id, group);
        }
      }
    }
  }
  const lands = plots
    .map((p) => p.land)
    .filter((l): l is number => typeof l === "number" && Number.isInteger(l));
  const templateLand = lands.length ? Math.min(...lands) : null;
  const plotIds: string[] = [];
  interface GroupAcc {
    plotIds: string[];
    /** Distinct positive groupPrice values seen on member plots. */
    groupPrices: Set<number>;
    sawZeroGroupPrice: boolean;
    /** Valid per-plot prices, in plot order. */
    prices: number[];
    inconsistent: boolean;
  }
  const groupMap = new Map<number, GroupAcc>();
  const implicitSingles: { id: string; price: number }[] = [];
  const seenIds = new Set<string>();
  const seenLocalIds = new Set<string>();
  for (const p of plots) {
    if (templateLand !== null && p.land !== templateLand) continue;
    const id = sceneId(p.id);
    if (id === null) {
      if (p.locked === true) continue;
      return { ok: false, code: "invalid_config",
        reason: "scene.farming.plots[].id must be a string or integer id" };
    }
    // Replicated lands without a `land` field repeat localId (and
    // sometimes id) per copy: the first copy is the template, later
    // copies are other players' farms, not extra plots for this one.
    // Without this a 100-plots/land x N-lands scene overflowed the
    // per-farm plot cap and every farm action failed invalid_config.
    if (templateLand === null) {
      const localId = sceneId(p.localId);
      if (localId !== null) {
        if (seenLocalIds.has(localId)) continue;
        seenLocalIds.add(localId);
      }
    }
    if (seenIds.has(id)) {
      // Duplicate id inside one template land is corrupt scene data;
      // only no-land replicated copies (handled above) may repeat.
      if (templateLand !== null) {
        return { ok: false, code: "invalid_config",
          reason: `duplicate plot id in scene.farming.plots: ${id}` };
      }
      continue;
    }
    seenIds.add(id);
    if (p.locked !== true) {
      plotIds.push(id);
      continue;
    }
    const group = farmGroupNumber(p.group) ?? catalogPlotGroup.get(id)
      ?? null;
    const groupPrice = p.groupPrice;
    const price = p.price;
    const groupPriceValid = groupPrice === undefined
      || isIntIn(groupPrice, 0, MAX_FARM_PRICE);
    const priceValid = price === undefined
      || isIntIn(price, 0, MAX_FARM_PRICE);
    if (group === null) {
      // Locked plot with no group anywhere: the client save flow buys
      // it singly at groupPrice/price, so model it as a one-plot
      // group (numbered after the explicit groups below) instead of
      // making it unpurchasable on the server. No price = not sold.
      const single = isIntIn(groupPrice, 1, MAX_FARM_PRICE) ? groupPrice
        : isIntIn(price, 0, MAX_FARM_PRICE) ? price : null;
      if (single !== null && groupPriceValid && priceValid) {
        implicitSingles.push({ id, price: single });
      }
      continue;
    }
    const entry = groupMap.get(group) ?? {
      plotIds: [], groupPrices: new Set<number>(),
      sawZeroGroupPrice: false, prices: [], inconsistent: false,
    };
    entry.plotIds.push(id);
    if (!groupPriceValid || !priceValid) entry.inconsistent = true;
    if (isIntIn(groupPrice, 1, MAX_FARM_PRICE)) {
      entry.groupPrices.add(groupPrice);
    } else if (groupPrice === 0) entry.sawZeroGroupPrice = true;
    if (isIntIn(price, 0, MAX_FARM_PRICE)) entry.prices.push(price);
    groupMap.set(group, entry);
  }
  const resolveGroupPrice = (
    group: number, e: GroupAcc,
  ): number | null => {
    if (e.inconsistent || catalogConflict.has(group)) return null;
    const catalog = catalogPrice.get(group);
    if (catalog !== undefined) {
      // Catalog vs on-plot groupPrice disagreement is ambiguous
      // scene data: never sell at a guessed price.
      if (e.groupPrices.size > 0
        && !(e.groupPrices.size === 1 && e.groupPrices.has(catalog))) {
        return null;
      }
      return catalog;
    }
    // One distinct positive groupPrice wins even when only some
    // member plots repeat it (others absent/0) — requiring it on
    // every plot silently excluded such groups from purchase.
    if (e.groupPrices.size === 1) return [...e.groupPrices][0];
    if (e.groupPrices.size > 1) return null;
    if (e.prices.length === e.plotIds.length && e.prices.length > 0) {
      // groupPrice absent/0: mirror the client (groupPrice > 0 ?
      // groupPrice : price). A price repeated identically on every
      // plot is the whole-group price (existing scene convention);
      // differing per-plot prices sum to the group total.
      if (e.prices.every((v) => v === e.prices[0])) return e.prices[0];
      const total = e.prices.reduce((a, b) => a + b, 0);
      return total <= MAX_FARM_PRICE ? total : null;
    }
    if (e.sawZeroGroupPrice && e.prices.length === 0) return 0;
    return null; // no usable scene price: never free, never guessed
  };
  const plotGroups: FarmPlotGroup[] = [];
  for (const [group, e] of [...groupMap.entries()]
    .sort((a, b) => a[0] - b[0])) {
    const price = resolveGroupPrice(group, e);
    if (price !== null && e.plotIds.length > 0) {
      plotGroups.push({ group, price, plotIds: e.plotIds });
    }
  }
  if (implicitSingles.length) {
    const used = new Set(plotGroups.map((g) => g.group));
    let nextGroup = used.size ? Math.max(...used) + 1 : 0;
    for (const single of implicitSingles) {
      while (used.has(nextGroup)) nextGroup++;
      if (nextGroup > MAX_PLOT_GROUP) break;
      plotGroups.push({ group: nextGroup, price: single.price,
        plotIds: [single.id] });
      used.add(nextGroup);
      nextGroup++;
    }
    plotGroups.sort((a, b) => a.group - b.group);
  }
  if (plotIds.length === 0 && plotGroups.length === 0) {
    return { ok: false, code: "invalid_config",
      reason: "scene.farming has no starter or purchasable plots" };
  }
  const crops: FarmCropDef[] = [];
  for (const raw of farming.crops) {
    if (!isRecord(raw)) {
      return { ok: false, code: "invalid_config",
        reason: "scene.farming.crops[] must be objects" };
    }
    const id = sceneId(raw.id);
    if (id === null) {
      return { ok: false, code: "invalid_config",
        reason: "scene.farming.crops[].id must be a string or integer id" };
    }
    crops.push({
      id,
      seedPrice: raw.seedPrice as number,
      sellPrice: raw.sellPrice as number,
      growthSec: raw.growthSec as number,
      yield: raw.yield as number,
      ...(raw.unlockLevel !== undefined
        ? { unlockLevel: raw.unlockLevel as number } : {}),
    });
  }
  const config: FarmConfig = {
    crops,
    plotIds,
    startingCoins: farming.startingCoins as number,
    ...(plotGroups.length ? { plotGroups } : {}),
  };
  const problems = validateFarmConfig(config);
  if (problems.length) {
    return { ok: false, code: "invalid_config", reason: problems[0] };
  }
  return {
    ok: true,
    extracted: {
      config,
      currencyName: typeof farming.currencyName === "string"
        && farming.currencyName.length >= 1
        && farming.currencyName.length <= 32
        ? farming.currencyName : "Coins",
    },
  };
}

/**
 * Canonical fingerprint of an action's honoured intent fields — the same
 * value applyFarmAction stores in state.processed and the endpoint stores
 * in farm_ledger.fingerprint. Null when the action is not fingerprintable.
 */
export function farmActionFingerprint(action: unknown): string | null {
  if (!isRecord(action)) return null;
  const intent: Record<string, unknown> = { type: action.type };
  switch (action.type) {
    case "sell":
      intent.cropId = action.cropId;
      intent.quantity = action.quantity;
      break;
    case "plant":
      intent.plotId = action.plotId;
      intent.cropId = action.cropId;
      break;
    case "water":
    case "harvest":
      intent.plotId = action.plotId;
      break;
    case "claim_daily_task":
      intent.taskId = action.taskId;
      break;
    case "buy_decoration":
      intent.decorationId = action.decorationId;
      break;
    case "place_decoration":
      intent.decorationId = action.decorationId;
      intent.instanceId = action.instanceId;
      intent.x = action.x;
      intent.y = action.y;
      intent.rotation = action.rotation ?? 0;
      break;
    case "remove_decoration":
      intent.instanceId = action.instanceId;
      break;
    case "buy_plot_group":
      // Normalised so group 1 and group "1" are the same intent for
      // idempotency (a retry in the other form replays, not conflicts).
      intent.group = farmGroupNumber(action.group) ?? action.group;
      break;
    default:
      return null;
  }
  try { return canonicalStringify(intent); } catch { return null; }
}

/**
 * Client-safe state view: processed idempotency fingerprints are never
 * exposed; every config plot is present (missing = empty, e.g. after a
 * scene update added plots) with derived server-time status.
 */
export function publicFarmState(
  state: FarmState, config: FarmConfig, serverNowMs: number,
) {
  const plots: Record<string, unknown> = {};
  for (const plotId of ownedPlotIds(state, config)) {
    const plot = state.plots[plotId] ?? { status: "empty" as const };
    plots[plotId] = { ...plot, ...farmPlotStatus(plot, serverNowMs) };
  }
  return {
    balance: state.balance,
    // xp+level always exposed, level derived from xp (legacy rows
    // seed xp from their stored level; see farmXp).
    xp: farmXp(state),
    level: farmLevel(state),
    inventory: { ...state.inventory },
    plots,
    daily: state.daily ? {
      date: state.daily.date,
      planted: { ...state.daily.planted },
      watered: state.daily.watered,
      harvested: { ...state.daily.harvested },
      sold: { ...state.daily.sold },
      claimed: [...state.daily.claimed],
    } : null,
    decorations: state.decorations ? {
      owned: { ...state.decorations.owned },
      placed: state.decorations.placed.map((pl) => ({ ...pl })),
    } : { owned: {}, placed: [] },
    unlockedGroups: unlockedPlotGroups(state),
    plotGroups: publicPlotGroups(state, config),
  };
}

// ---------------------------------------------------------------------------
// Daily tasks + decorations (server side, pure).
//
// Daily tasks are generated deterministically from (userId, UTC date,
// config crops): same inputs always give the same 3 tasks, on any
// isolate, with no stored task table. Rewards derive from server crop
// prices and are hard-capped. Claiming checks the in-state progress
// counters (moved only by accepted actions above), is idempotent per
// idempotency key, and a task can be paid at most once per day even
// under different keys (`daily.claimed`).
//
// Decorations have a fixed server catalog: prices exist only here, a
// client-sent price is never read. Placement is owned-only, inside
// DECOR_BOUNDS, one decoration per cell, capped counts.
// ---------------------------------------------------------------------------

export const MAX_DAILY_TASKS = 3;
export const MAX_DAILY_TASK_REWARD = 5_000;
export const MAX_DECORATION_OWNED = 500;
export const MAX_PLACED_DECORATIONS = 200;
export const DECOR_BOUNDS = { minX: 0, maxX: 63, minY: 0, maxY: 63 } as const;

export interface FarmDecorationDef {
  id: string;
  name: string;
  price: number;
}

/** Server-only decoration catalog (prices in the farm's own coins). */
export const FARM_DECORATIONS: readonly FarmDecorationDef[] = [
  { id: "stone-path", name: "Stone Path", price: 80 },
  { id: "wooden-fence", name: "Wooden Fence", price: 150 },
  { id: "flower-bed", name: "Flower Bed", price: 120 },
  { id: "lamp-post", name: "Lamp Post", price: 300 },
  { id: "scarecrow", name: "Scarecrow", price: 450 },
  { id: "pond", name: "Pond", price: 800 },
  { id: "windmill", name: "Windmill", price: 2_500 },
];
const FARM_DECORATION_IDS = new Set(FARM_DECORATIONS.map((d) => d.id));
export function farmDecoration(id: unknown): FarmDecorationDef | null {
  return FARM_DECORATIONS.find((d) => d.id === id) ?? null;
}

export type DailyTaskKind = "plant" | "water" | "harvest" | "sell";

export interface DailyTask {
  id: string;
  date: string;
  kind: DailyTaskKind;
  cropId: string | null;
  target: number;
  /** Coins paid on claim; server-derived and capped. */
  reward: number;
}

/** FNV-1a 32-bit + mulberry32: small deterministic PRNG for task seeds. */
function seededRandom(seedText: string): () => number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seedText.length; i++) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Today's tasks for one player. Pure and deterministic: seeded by
 * user + UTC date + the config's crop ids, so a scene update that
 * changes crops changes tasks, and yesterday's task ids never match
 * today's claim set.
 */
export function generateDailyTasks(
  userId: string, config: FarmConfig, serverNowMs: number,
): DailyTask[] {
  const problems = validateFarmConfig(config);
  if (problems.length || typeof userId !== "string"
    || userId.length < 1 || userId.length > 128) return [];
  const date = farmUtcDate(serverNowMs);
  const rand = seededRandom(
    `${userId}|${date}|${config.crops.map((c) => c.id).join(",")}`);
  const kinds: DailyTaskKind[] = ["harvest", "sell", "plant", "water"];
  // Deterministic shuffle of kinds; take MAX_DAILY_TASKS distinct kinds.
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
  }
  const tasks: DailyTask[] = [];
  for (const kind of kinds.slice(0, MAX_DAILY_TASKS)) {
    const crop = kind === "water" ? null
      : config.crops[Math.floor(rand() * config.crops.length)];
    const target = kind === "sell" ? 2 + Math.floor(rand() * 7)
      : 2 + Math.floor(rand() * 5);
    // Reward scales with the crop's server sell price, hard-capped and
    // never negative/zero, whatever the scene config says.
    const base = crop ? crop.sellPrice * target : 25 * target;
    const reward = Math.min(MAX_DAILY_TASK_REWARD,
      Math.max(10, Math.round(base / 2)));
    tasks.push({
      id: `daily:${date}:${kind}:${crop?.id ?? "-"}`,
      date, kind, cropId: crop?.id ?? null, target, reward,
    });
  }
  return tasks;
}

/** Current progress toward a task (0 when the stored day is not today). */
export function dailyTaskProgress(
  state: FarmState, task: DailyTask, serverNowMs: number,
): number {
  const daily = state.daily;
  if (!daily || daily.date !== farmUtcDate(serverNowMs)
    || task.date !== daily.date) return 0;
  switch (task.kind) {
    case "plant": return daily.planted[task.cropId ?? ""] ?? 0;
    case "water": return daily.watered;
    case "harvest": return daily.harvested[task.cropId ?? ""] ?? 0;
    case "sell": return daily.sold[task.cropId ?? ""] ?? 0;
  }
}

/** Tasks with progress/claimed flags for display. */
export function publicDailyTasks(
  state: FarmState, userId: string, config: FarmConfig,
  serverNowMs: number,
) {
  const claimed = state.daily?.date === farmUtcDate(serverNowMs)
    ? state.daily.claimed : [];
  return generateDailyTasks(userId, config, serverNowMs).map((task) => {
    const progress = dailyTaskProgress(state, task, serverNowMs);
    return {
      ...task,
      progress: Math.min(progress, task.target),
      complete: progress >= task.target,
      claimed: claimed.includes(task.id),
    };
  });
}

type Prepared =
  | { ok: true; next: FarmState; key: string; fingerprint: string }
  | { ok: false; result: FarmApplyResult };

/** Shared validation + idempotency gate for the actions below. */
function prepareFarmAction(
  state: FarmState, config: FarmConfig, action: unknown,
  serverNowMs: number, expectedType: FarmAction["type"],
): Prepared {
  const configProblems = validateFarmConfig(config);
  if (configProblems.length) {
    return { ok: false, result: reject("invalid_config", configProblems[0]) };
  }
  const stateProblems = validateFarmState(state, config);
  if (stateProblems.length) {
    return { ok: false, result: reject("invalid_state", stateProblems[0]) };
  }
  if (!Number.isFinite(serverNowMs) || serverNowMs < 0) {
    return { ok: false,
      result: reject("invalid_action", "server time is invalid") };
  }
  if (!isRecord(action) || action.type !== expectedType) {
    return { ok: false,
      result: reject("invalid_action", `action.type must be ${expectedType}`) };
  }
  const keyError = validateIdempotencyKey(action.idempotencyKey);
  if (keyError) return { ok: false, result: reject("invalid_action", keyError) };
  const key = action.idempotencyKey as string;
  const fingerprint = farmActionFingerprint(action);
  if (!fingerprint) {
    return { ok: false,
      result: reject("invalid_action", "action payload is not fingerprintable") };
  }
  const prior = state.processed[key];
  if (prior !== undefined) {
    if (prior !== fingerprint) {
      return { ok: false, result: reject("idempotency_conflict",
        "Idempotency key already used with a different payload") };
    }
    const replayState = cloneState(state);
    return { ok: false, result: {
      ok: true, replayed: true, state: replayState, delta: 0,
      xp: replayState.xp ?? 0, level: replayState.level,
      balanceAfter: state.balance,
      event: { action: expectedType, plotId: null,
        cropId: typeof action.cropId === "string" ? action.cropId : null,
        quantity: 0, idempotencyKey: key },
    } };
  }
  return { ok: true, next: cloneState(state), key, fingerprint };
}

function finishFarmAction(
  next: FarmState, key: string, fingerprint: string,
  action: FarmAction["type"], delta: number,
  cropId: string | null, quantity: number,
): FarmApplyResult {
  if (next.balance < 0
    || Object.values(next.inventory).some((q) => q < 0)) {
    return reject("invalid_state", "transition would make a balance negative");
  }
  next.processed[key] = fingerprint;
  const keys = Object.keys(next.processed);
  if (keys.length > MAX_PROCESSED_KEYS) {
    for (const old of keys.slice(0, keys.length - MAX_PROCESSED_KEYS)) {
      delete next.processed[old];
    }
  }
  normalizeXp(next);
  return {
    ok: true, replayed: false, state: next, delta,
    xp: next.xp ?? 0, level: next.level,
    balanceAfter: next.balance,
    event: { action, plotId: null, cropId, quantity, idempotencyKey: key },
  };
}

/**
 * Claim a completed daily task. Reward comes from the server-generated
 * task only (client-sent reward/price fields are never read), is
 * capped, and is paid at most once per task per day.
 */
export function claimDailyTask(
  state: FarmState, config: FarmConfig, userId: string,
  action: unknown, serverNowMs: number,
): FarmApplyResult {
  const prepared = prepareFarmAction(
    state, config, action, serverNowMs, "claim_daily_task");
  if (!prepared.ok) return prepared.result;
  const { next, key, fingerprint } = prepared;
  const taskId = (action as Record<string, unknown>).taskId;
  if (typeof taskId !== "string" || taskId.length > 128) {
    return reject("invalid_action", "taskId is required");
  }
  const task = generateDailyTasks(userId, config, serverNowMs)
    .find((t) => t.id === taskId);
  if (!task) {
    return reject("task_not_found",
      "task is not one of today's tasks for this player");
  }
  const daily = rollDaily(next, serverNowMs);
  if (daily.claimed.includes(task.id)) {
    return reject("already_claimed", "daily task reward already claimed");
  }
  const progress = dailyTaskProgress(next, task, serverNowMs);
  if (progress < task.target) {
    return reject("task_not_complete",
      `progress ${progress}/${task.target} for ${task.kind} task`);
  }
  const reward = Math.min(MAX_DAILY_TASK_REWARD, Math.max(0, task.reward));
  if (next.balance + reward > Number.MAX_SAFE_INTEGER) {
    return reject("invalid_action", "balance would overflow");
  }
  next.balance += reward;
  daily.claimed.push(task.id);
  return finishFarmAction(next, key, fingerprint,
    "claim_daily_task", reward, task.cropId, 1);
}

/** Buy one decoration at the server catalog price (client price ignored). */
export function buyDecoration(
  state: FarmState, config: FarmConfig, action: unknown,
  serverNowMs: number,
): FarmApplyResult {
  const prepared = prepareFarmAction(
    state, config, action, serverNowMs, "buy_decoration");
  if (!prepared.ok) return prepared.result;
  const { next, key, fingerprint } = prepared;
  const def = farmDecoration(
    (action as Record<string, unknown>).decorationId);
  if (!def) return reject("unknown_decoration", "unknown decoration");
  if (next.balance < def.price) {
    return reject("insufficient_balance",
      `${def.id} costs ${def.price}, balance is ${next.balance}`);
  }
  next.decorations ??= { owned: {}, placed: [] };
  const owned = next.decorations.owned[def.id] ?? 0;
  if (owned >= MAX_DECORATION_OWNED) {
    return reject("invalid_action", `already own the maximum ${def.id}`);
  }
  next.balance -= def.price;
  next.decorations.owned[def.id] = owned + 1;
  return finishFarmAction(next, key, fingerprint,
    "buy_decoration", -def.price, null, 1);
}

/** Place an owned decoration: bounds, rotation, one per cell, owned-only. */
export function placeDecoration(
  state: FarmState, config: FarmConfig, action: unknown,
  serverNowMs: number,
): FarmApplyResult {
  const prepared = prepareFarmAction(
    state, config, action, serverNowMs, "place_decoration");
  if (!prepared.ok) return prepared.result;
  const { next, key, fingerprint } = prepared;
  const a = action as Record<string, unknown>;
  const def = farmDecoration(a.decorationId);
  if (!def) return reject("unknown_decoration", "unknown decoration");
  if (!isId(a.instanceId)) {
    return reject("invalid_action", "instanceId is required");
  }
  const rotation = a.rotation ?? 0;
  if (![0, 90, 180, 270].includes(rotation as number)) {
    return reject("invalid_action", "rotation must be 0, 90, 180 or 270");
  }
  if (!isIntIn(a.x, DECOR_BOUNDS.minX, DECOR_BOUNDS.maxX)
    || !isIntIn(a.y, DECOR_BOUNDS.minY, DECOR_BOUNDS.maxY)) {
    return reject("placement_out_of_bounds",
      `x/y must be integers within ${DECOR_BOUNDS.minX}-${DECOR_BOUNDS.maxX}`
      + ` / ${DECOR_BOUNDS.minY}-${DECOR_BOUNDS.maxY}`);
  }
  next.decorations ??= { owned: {}, placed: [] };
  const owned = next.decorations.owned[def.id] ?? 0;
  const placedCount = next.decorations.placed
    .filter((pl) => pl.decorationId === def.id).length;
  if (placedCount >= owned) {
    return reject("decoration_not_owned",
      `no unplaced ${def.id} owned (owned ${owned}, placed ${placedCount})`);
  }
  if (next.decorations.placed.length >= MAX_PLACED_DECORATIONS) {
    return reject("invalid_action", "placed decoration limit reached");
  }
  if (next.decorations.placed.some((pl) => pl.instanceId === a.instanceId)) {
    return reject("duplicate_instance",
      `instanceId already placed: ${a.instanceId}`);
  }
  if (next.decorations.placed.some((pl) => pl.x === a.x && pl.y === a.y)) {
    return reject("placement_occupied",
      `cell ${a.x},${a.y} already has a decoration`);
  }
  next.decorations.placed.push({
    instanceId: a.instanceId, decorationId: def.id,
    x: a.x as number, y: a.y as number,
    rotation: rotation as 0 | 90 | 180 | 270,
  });
  return finishFarmAction(next, key, fingerprint,
    "place_decoration", 0, null, 1);
}

/** Remove a placed decoration back to owned stock (no refund). */
export function removeDecoration(
  state: FarmState, config: FarmConfig, action: unknown,
  serverNowMs: number,
): FarmApplyResult {
  const prepared = prepareFarmAction(
    state, config, action, serverNowMs, "remove_decoration");
  if (!prepared.ok) return prepared.result;
  const { next, key, fingerprint } = prepared;
  const instanceId = (action as Record<string, unknown>).instanceId;
  if (!isId(instanceId)) {
    return reject("invalid_action", "instanceId is required");
  }
  next.decorations ??= { owned: {}, placed: [] };
  const index = next.decorations.placed
    .findIndex((pl) => pl.instanceId === instanceId);
  if (index === -1) {
    return reject("instance_not_found", `no placed decoration ${instanceId}`);
  }
  next.decorations.placed.splice(index, 1);
  return finishFarmAction(next, key, fingerprint,
    "remove_decoration", 0, null, 1);
}

/**
 * Buy one locked plot group at the scene price (client-sent price /
 * balance fields are never read; the SERVER balance is the only
 * spendable balance — save-side coins the server never saw cannot
 * fund a purchase, and publicPlotGroups.affordable exposes that).
 * Any unowned group may be bought in any order, matching the client
 * save flow: the old ascending-order-only rule rejected purchases
 * despite sufficient coins whenever the player tapped a later group
 * or an earlier group was unlocked save-side only. Idempotent per
 * key (replay is a no-op success), and buying an already-owned
 * group under a fresh key (e.g. retry after a lost response, where
 * the client mints a new key per tap) is also a no-charge success,
 * ledgered with delta 0 — never re-charged, never a spurious
 * failure. Balance can never go negative: insufficient funds
 * change nothing.
 */
export function buyPlotGroup(
  state: FarmState, config: FarmConfig, action: unknown,
  serverNowMs: number,
): FarmApplyResult {
  const prepared = prepareFarmAction(
    state, config, action, serverNowMs, "buy_plot_group");
  if (!prepared.ok) return prepared.result;
  const { next, key, fingerprint } = prepared;
  const group = farmGroupNumber(
    (action as Record<string, unknown>).group);
  if (group === null) {
    return reject("invalid_action",
      `group must be an integer 0-${MAX_PLOT_GROUP}`);
  }
  const groups = farmPlotGroups(config);
  const def = groups.find((g) => g.group === group);
  if (!def) {
    return reject("unknown_plot_group",
      `plot group ${group} is not purchasable in this game`);
  }
  const unlocked = new Set(unlockedPlotGroups(next));
  if (unlocked.has(group)) {
    // Already owned: idempotent no-charge success (see doc above).
    // Plots are materialised in case state predates the group.
    for (const plotId of def.plotIds) {
      next.plots[plotId] ??= { status: "empty" };
    }
    return finishFarmAction(next, key, fingerprint,
      "buy_plot_group", 0, null, 0);
  }
  if (next.balance < def.price) {
    return reject("insufficient_balance",
      `plot group ${group} costs ${def.price},`
      + ` server balance is ${next.balance}`);
  }
  next.balance -= def.price;
  next.unlockedGroups = [...unlocked, group].sort((a, b) => a - b);
  for (const plotId of def.plotIds) {
    next.plots[plotId] ??= { status: "empty" };
  }
  return finishFarmAction(next, key, fingerprint,
    "buy_plot_group", -def.price, null, def.plotIds.length);
}

// ---------------------------------------------------------------------------
// Remote crop/decor sync (read-only public view for lobby members).
//
// What other players may see of a farm: level, unlocked groups, each
// owned plot's crop + server-time growth status, and placed
// decorations. What they may never see: balance, inventory, daily
// progress/claims, decoration stock counts, processed idempotency
// keys/fingerprints. The endpoint additionally excludes the caller,
// requires fresh lobby membership, and caps the member count.
// ---------------------------------------------------------------------------

export function publicRemoteFarmState(
  state: FarmState, config: FarmConfig, serverNowMs: number,
) {
  const cropIds = new Set(config.crops.map((c) => c.id));
  const plots: Record<string, unknown> = {};
  for (const plotId of ownedPlotIds(state, config)
    .slice(0, MAX_REMOTE_PLOTS_PER_MEMBER)) {
    const raw = state.plots?.[plotId];
    const plot: FarmPlotState = raw && raw.status === "growing"
      && cropIds.has(raw.cropId)
      && Number.isFinite(raw.readyAtMs) && Number.isFinite(raw.plantedAtMs)
      ? raw : { status: "empty" };
    const derived = farmPlotStatus(plot, serverNowMs);
    plots[plotId] = plot.status === "growing"
      ? { status: derived.status, cropId: plot.cropId,
          readyAtMs: plot.readyAtMs, remainingMs: derived.remainingMs,
          needsWater: derived.needsWater }
      : { status: "empty", cropId: null, readyAtMs: null,
          remainingMs: 0, needsWater: false };
  }
  const placed = Array.isArray(state.decorations?.placed)
    ? state.decorations.placed : [];
  return {
    level: farmLevel(state),
    unlockedGroups: unlockedPlotGroups(state),
    plots,
    decorations: {
      placed: placed
        .filter((pl) => isRecord(pl) && isId(pl.instanceId)
          && typeof pl.decorationId === "string"
          && FARM_DECORATION_IDS.has(pl.decorationId))
        .slice(0, MAX_REMOTE_DECORATIONS_PER_MEMBER)
        .map((pl) => ({
          instanceId: pl.instanceId, decorationId: pl.decorationId,
          x: pl.x, y: pl.y, rotation: pl.rotation,
        })),
    },
  };
}

export interface RemoteFarmMemberInput {
  userId: string;
  username: string;
  slot: number;
  /** Parsed farm_state.state_json, or null when the member has none. */
  state: unknown;
  version?: number | null;
}

/**
 * Build the remote-sync member list: the caller is always excluded
 * (even if the query returned them), duplicates collapse to the
 * lowest slot, order is by slot, and the list is capped. Members
 * without a farm row — or with corrupt/invalid state — are reported
 * as available:false with farm:null (never fabricated, and their
 * rows are never created by a read).
 */
export function buildRemoteFarmSync(
  members: readonly RemoteFarmMemberInput[],
  config: FarmConfig, serverNowMs: number, ownUserId: string,
  cap: number = MAX_REMOTE_FARM_MEMBERS,
) {
  const limit = Math.max(0, Math.min(MAX_REMOTE_FARM_MEMBERS,
    Number.isInteger(cap) ? cap : MAX_REMOTE_FARM_MEMBERS));
  const byUser = new Map<string, RemoteFarmMemberInput>();
  for (const m of members) {
    if (!m || typeof m.userId !== "string" || m.userId === ownUserId) {
      continue;
    }
    const prior = byUser.get(m.userId);
    if (!prior || m.slot < prior.slot) byUser.set(m.userId, m);
  }
  return [...byUser.values()]
    .sort((a, b) => a.slot - b.slot
      || (a.userId < b.userId ? -1 : 1))
    .slice(0, limit)
    .map((m) => {
      const valid = isRecord(m.state)
        && validateFarmState(m.state, config).length === 0;
      return {
        userId: m.userId,
        username: typeof m.username === "string"
          ? m.username.slice(0, 64) : "",
        slot: m.slot,
        available: valid,
        farmVersion: valid && typeof m.version === "number"
          ? m.version : null,
        farm: valid
          ? publicRemoteFarmState(m.state as FarmState, config, serverNowMs)
          : null,
      };
    });
}
