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
 * with buy_plot_group at the scene price, in group order; the purchase
 * is idempotent and ledgered like every other action, and only then do
 * the group's plots become plantable. Remote (lobby) farm sync exposes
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

export const MAX_FARM_PLOTS = 500;
export const MAX_FARM_CROPS = 50;
export const MAX_FARM_PRICE = 1_000_000_000;
export const MAX_FARM_STARTING_COINS = 100_000;
export const MAX_SELL_QUANTITY = 10_000;
/** Scene plot groups are numbered 0-20 (validateSceneFarming bound). */
export const MAX_PLOT_GROUP = 20;
export const MAX_PLOT_GROUPS = MAX_PLOT_GROUP + 1;
/** Remote lobby sync caps: lobby capacity is at most 50, own excluded. */
export const MAX_REMOTE_FARM_MEMBERS = 49;
export const MAX_REMOTE_PLOTS_PER_MEMBER = MAX_FARM_PLOTS;
export const MAX_REMOTE_DECORATIONS_PER_MEMBER = 200;
/** In-state replay memory; farm_ledger's UNIQUE key covers older replays. */
export const MAX_PROCESSED_KEYS = 5_000;

export interface FarmCropDef {
  id: string;
  seedPrice: number;
  sellPrice: number;
  growthSec: number;
  yield: number;
  unlockLevel?: number;
}

export interface FarmPlotGroup {
  /** Scene group number (0-20); groups are bought in ascending order. */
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
  level: number;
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
   * Must be a prefix of the config's sorted groups: groups are bought
   * in order, so any other shape is corrupt/tampered state.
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
  | "unknown_plot_group" | "plot_group_owned" | "plot_group_locked"
  | "plot_locked";

export type FarmApplyResult =
  | {
      ok: true;
      replayed: boolean;
      state: FarmState;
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
  if (!Array.isArray(config.plotIds) || config.plotIds.length < 1
    || config.plotIds.length > MAX_FARM_PLOTS) {
    problems.push(`plotIds must be an array of 1-${MAX_FARM_PLOTS} plot ids`);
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
    }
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

/** Plot-group catalog view with ownership / next-purchasable flags. */
export function publicPlotGroups(state: FarmState, config: FarmConfig) {
  const unlocked = new Set(unlockedPlotGroups(state));
  const groups = farmPlotGroups(config);
  const next = groups.find((g) => !unlocked.has(g.group));
  return groups.map((g) => ({
    group: g.group,
    price: g.price,
    plotIds: [...g.plotIds],
    owned: unlocked.has(g.group),
    purchasable: next?.group === g.group,
  }));
}

/** Validate persisted state before trusting it (corrupt/tampered rows). */
export function validateFarmState(state: unknown, config: FarmConfig): string[] {
  const problems: string[] = [];
  if (!isRecord(state)) return ["farm state must be an object"];
  if (!isIntIn(state.balance, 0, Number.MAX_SAFE_INTEGER)) {
    problems.push("balance must be a non-negative integer");
  }
  if (!isIntIn(state.level, 1, 99)) problems.push("level must be an integer 1-99");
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
    const groups = farmPlotGroups(config);
    const raw = state.unlockedGroups;
    if (!Array.isArray(raw) || raw.length > groups.length
      || raw.some((g) => !isIntIn(g, 0, MAX_PLOT_GROUP))
      || new Set(raw).size !== raw.length) {
      problems.push("unlockedGroups is invalid");
    } else {
      // Groups are bought in ascending order, so the purchased set
      // must be exactly a prefix of the config's sorted groups.
      const sorted = [...raw].sort((a, b) => a - b);
      const prefix = groups.slice(0, sorted.length).map((g) => g.group);
      if (sorted.some((g, i) => g !== prefix[i])) {
        problems.push(
          "unlockedGroups must be a purchased prefix of the plot groups");
      }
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
  return {
    balance: state.balance,
    level: state.level,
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
      return {
        ok: true, replayed: true, state: cloneState(state), delta: 0,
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
          `${crop.id} unlocks at level ${crop.unlockLevel ?? 1}`);
      }
      if (next.balance < crop.seedPrice) {
        return reject("insufficient_balance",
          `seed costs ${crop.seedPrice}, balance is ${next.balance}`);
      }
      next.balance -= crop.seedPrice;
      delta = -crop.seedPrice;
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

  return {
    ok: true,
    replayed: false,
    state: next,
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
// players' copies. Locked plots with a valid group (0-20) and a consistent group price
// (groupPrice, else the per-plot price repeated on every plot of the
// group) become purchasable plotGroups — they are NOT starter plots
// and stay unplantable until buy_plot_group pays the scene price.
// Locked plots without a valid group/price, and groups whose plots
// disagree on price, are excluded entirely (never sold at a guessed
// price, never free). Land-slot assignment remains a lobby concern.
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
  const lands = plots
    .map((p) => p.land)
    .filter((l): l is number => typeof l === "number" && Number.isInteger(l));
  const templateLand = lands.length ? Math.min(...lands) : null;
  const plotIds: string[] = [];
  const groupMap = new Map<number,
    { price: number; plotIds: string[]; inconsistent: boolean }>();
  for (const p of plots) {
    if (templateLand !== null && p.land !== templateLand) continue;
    if (p.locked === true) {
      const group = p.group;
      const price = p.groupPrice ?? p.price;
      if (!isIntIn(group, 0, MAX_PLOT_GROUP)
        || !isIntIn(price, 0, MAX_FARM_PRICE)) continue;
      const entry = groupMap.get(group)
        ?? { price, plotIds: [], inconsistent: false };
      const id = sceneId(p.id);
      if (id === null || entry.plotIds.includes(id)
        || entry.price !== price) {
        entry.inconsistent = true;
      } else {
        entry.plotIds.push(id);
      }
      groupMap.set(group, entry);
      continue;
    }
    const id = sceneId(p.id);
    if (id === null) {
      return { ok: false, code: "invalid_config",
        reason: "scene.farming.plots[].id must be a string or integer id" };
    }
    plotIds.push(id);
  }
  const plotGroups: FarmPlotGroup[] = [...groupMap.entries()]
    .filter(([, e]) => !e.inconsistent && e.plotIds.length > 0)
    .map(([group, e]) => ({ group, price: e.price, plotIds: e.plotIds }))
    .sort((a, b) => a.group - b.group);
  if (plotIds.length === 0) {
    return { ok: false, code: "invalid_config",
      reason: "scene.farming has no unlocked starter plots" };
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
      intent.group = action.group;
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
    level: state.level,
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
    return { ok: false, result: {
      ok: true, replayed: true, state: cloneState(state), delta: 0,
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
  return {
    ok: true, replayed: false, state: next, delta,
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
 * balance fields are never read). Groups are bought in ascending
 * order — the next unpurchased group only — so progression pricing
 * cannot be skipped. Idempotent per key (replay is a no-op success);
 * buying an owned group under a new key is rejected, never re-charged.
 * Balance can never go negative: insufficient funds change nothing.
 */
export function buyPlotGroup(
  state: FarmState, config: FarmConfig, action: unknown,
  serverNowMs: number,
): FarmApplyResult {
  const prepared = prepareFarmAction(
    state, config, action, serverNowMs, "buy_plot_group");
  if (!prepared.ok) return prepared.result;
  const { next, key, fingerprint } = prepared;
  const group = (action as Record<string, unknown>).group;
  if (!isIntIn(group, 0, MAX_PLOT_GROUP)) {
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
    return reject("plot_group_owned",
      `plot group ${group} is already unlocked`);
  }
  const nextGroup = groups.find((g) => !unlocked.has(g.group));
  if (nextGroup && nextGroup.group !== group) {
    return reject("plot_group_locked",
      `buy plot group ${nextGroup.group} (price ${nextGroup.price})`
      + ` before group ${group}`);
  }
  if (next.balance < def.price) {
    return reject("insufficient_balance",
      `plot group ${group} costs ${def.price}, balance is ${next.balance}`);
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
    level: isIntIn(state.level, 1, 99) ? state.level : 1,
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
