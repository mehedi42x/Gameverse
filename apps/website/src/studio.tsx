// GameVerse Studio — standalone visual editor webpage (studio.html).
// Edits scene format v4 (3D platforms/checkpoints/finish/spawn + objects,
// triggers, rules, sky), deploys and publishes through the same single
// backend as website + app. v3 scenes are migrated to v4 in memory.
// Protected: Boy/Girl model/movement/animation are platform-controlled and
// cannot be edited here (no speed/jump/gravity controls).
// Controls are engine-controlled: joystick/jump/camera/chat/settings cannot
// be changed by developers — Studio offers no control editing, and scenes
// contain no top-level controls/hud/input/buttons/joystick/camera fields.
// Generic runtime: scene.runtime (optional, version 1) is a declarative
// game program (capabilities/variables/formulas/player state/entities/
// prefabs/zones/terrain/inputActions/hud elements/quests/dialogues/
// economy/events/multiplayer/save) preserved exactly on load/import/
// save/export/deploy. inputActions bind game logic to engine control
// events and runtime.hud declares game HUD elements; runtime.player may
// declare health/stamina/inventory/currencies/tags only.
// Generic systems: scene.systems.growGrid/carryQuest (optional, v4) are
// preserved on load/save/export/deploy; legacy scene.farming/eggsteal
// imports alias to them. The Farm template declares a growGrid system;
// palette types are generic cell/station/building.
// Contract: rotY in degrees; object x/y/z is the CENTRE; sky.fog is a
 // visibility distance (0 = no fog); logic.target is a destination object id
 // string (teleport); trigger action uses the logic.onTouch vocabulary;
 // animation speed is deg/sec for spin, units/sec otherwise.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, getToken, ApiError, type ApiAsset, type ApiAuditFinding,
  type ApiAuditReport, type ApiAuditTool, type ApiGame, type ApiUser,
  type ApiVersion, type ApiPublishReview } from "./api";
import VisualCanvas, { VISUAL_NODE_TYPES, VISUAL_EVENTS, makeVisualNode,
  parseVisualGraph } from "./visual-canvas";
import "./studio.css";

/* ---------------------------------------------------------------- types */
interface Platform { x: number; y: number; z: number; w: number; d: number; h: number; color?: string; texture?: string }
interface Point { x: number; y: number; z: number }
type ObjType = "box" | "sphere" | "cylinder" | "cone" | "tree" | "house" | "rock"
  | "coin" | "star" | "npc" | "enemy" | "door" | "sign"
  | "cell" | "station" | "building"
  | "island" | "spike" | "hammer" | "crystal" | "cloud" | "ladder"
  | "spring" | "gate" | "balloon";
type Texture = "none" | "grass" | "brick" | "wood" | "stone" | "metal" | "water" | "lava" | "checker";
type AnimKind = "none" | "spin" | "bob" | "move" | "bounce" | "swing";
type Axis = "x" | "y" | "z";
type OnTouch = "none" | "collect" | "damage" | "heal" | "win" | "lose" | "teleport" | "message" | "kill" | "spring" | "knockback";
type WinCondition = "finish" | "collect_all" | "reach_score";
interface SceneObject {
  id: string; type: ObjType; x: number; y: number; z: number;
  sx: number; sy: number; sz: number; rotY: number; color: string;
  texture: Texture; solid: boolean; color2?: string;
  cycle?: { period: number; on: number; phase?: number };
  crumble?: boolean; climb?: boolean;
  /** Game-declared presentation/role (generic cell/station/building). */
  sign?: string; paint?: string; accent?: string; goods?: string[];
  role?: string; visual?: string;
  parcel?: number; localId?: string; stationId?: string;
  stationRole?: string; profile?: unknown;
  animation: { kind: AnimKind; axis: Axis; distance: number; speed: number;
    phase?: number; amplitude?: number };
  logic: { onTouch: OnTouch; amount: number; message: string; target: string }; // target = destination object id (teleport)
}
interface Trigger { x: number; y: number; z: number; r: number; action: OnTouch; message: string }
/** Generic growGrid system contract (scene.systems.growGrid, optional).
 *  cells x/z are interaction centres, y the ground surface; cell ids match
 *  the corresponding "cell" object ids in the template. Nested extras
 *  (shape/premium/tier, station sign/paint/accent/goods/role/visual, ...)
 *  are game declarations and survive Studio round-trips. */
interface GrowItemKind {
  id: string; name: string; seedPrice: number; sellPrice: number;
  growthSec: number; yield: number; color: string; unlockLevel: number;
  [extra: string]: unknown;
}
interface StationPoint extends Point {
  id?: string; role?: string; sign?: string; paint?: string;
  accent?: string; goods?: string[]; visual?: string;
  [extra: string]: unknown;
}
interface GrowGridConfig {
  enabled: boolean; legacySaveKey?: string;
  legacyStateKeys?: Record<string, string>; ownerName?: string;
  labels?: Record<string, unknown>;
  currencyName: string; startingCoins: number;
  /** Developer-controlled lobby size (1-50); Farm template uses 6. */
  multiplayer?: { enabled: boolean; maxPlayers: number;
    lands?: number; plotsPerLand?: number; [extra: string]: unknown };
  parcels?: Array<Record<string, unknown>>;
  cells: Array<{ id: string; x: number; y: number; z: number;
    land?: number; localId?: string; locked?: boolean; price?: number;
    group?: number; groupPrice?: number; [extra: string]: unknown }>;
  stations: Record<string, StationPoint> | StationPoint[];
  itemKinds: GrowItemKind[];
}
interface SceneSystems {
  growGrid?: GrowGridConfig;
  carryQuest?: Record<string, unknown>;
}
interface Scene {
  format: "3d"; version: 4; spawn: Point; platforms: Platform[];
  checkpoints: Point[]; finish: Platform | null; voidY: number;
  sky: { color: string; fog: number };
  objects: SceneObject[]; triggers: Trigger[];
  rules: { winCondition: WinCondition; lives: number; timerSec: number;
    scoreTarget: number; fallRespawn?: string };
  systems?: SceneSystems;
  interactions?: Interactions;
  runtime?: SceneRuntime;
  stages?: unknown; bounds?: unknown; name?: string;
}
/** Game-declared focus/action definitions: the app is a generic
 *  engine and reads interactables/radius/priority/state rules here. */
interface InteractionRule { when?: string; action: string; icon?: string;
  glyph?: string; label: string; badge?: string }
interface Interactable extends Partial<InteractionRule> {
  id: string; kind: string; point?: Point; source?: string;
  ownLandOnly?: boolean; idField?: string; radius: number; priority?: number;
  states?: InteractionRule[];
}
interface Interactions { version: 1;
  focus?: { mode: "nearest"; maxVertical?: number };
  interactables: Interactable[] }
/** Generic declarative game program (scene.runtime, version 1): the app
 *  is an OS-like runtime with no genre/rules of its own. Nested
 *  declarations (entity components, instructions, quests, dialogues,
 *  economy, ...) are preserved exactly through Studio round-trips;
 *  validate() flags basic runtime errors and the backend re-validates
 *  strictly on deploy. */
type RuntimeInstruction = { op: string; [extra: string]: unknown };
type RuntimeInputControl = "context" | "jump" | "sit" | "lie" | "run"
  | "joystick" | "camera";
type RuntimeInputTrigger = "pressed" | "released" | "held" | "axis";
type RuntimeHudKind = "text" | "bar" | "chip" | "counter";
interface SceneRuntime {
  version: 1; enabled?: boolean;
  capabilities?: string[];
  variables?: Record<string, unknown>;
  formulas?: Record<string, string>;
  /** Player state only — model/rig/movement/animation/speed/jump/
   *  gravity are platform-controlled and rejected. */
  player?: { health?: unknown; stamina?: unknown; inventory?: unknown;
    currencies?: unknown; tags?: string[]; [extra: string]: unknown };
  entities?: Array<Record<string, unknown>>;
  prefabs?: Record<string, unknown>;
  zones?: Array<Record<string, unknown>>;
  terrain?: { heightfield?: unknown; streaming?: Record<string, unknown>;
    [extra: string]: unknown };
  inputActions?: Array<{ id: string; control: RuntimeInputControl;
    trigger?: RuntimeInputTrigger; when?: string;
    do?: RuntimeInstruction[]; label?: string; icon?: string;
    [extra: string]: unknown }>;
  hud?: { enabled?: boolean;
    elements?: Array<{ id: string; kind: RuntimeHudKind; label?: string;
      value?: unknown; max?: unknown; visibleWhen?: string;
      anchor?: unknown; [extra: string]: unknown }>;
    [extra: string]: unknown };
  quests?: Array<Record<string, unknown>>;
  dialogues?: Array<Record<string, unknown>>;
  economy?: { currencies?: unknown; items?: unknown; shops?: unknown;
    [extra: string]: unknown };
  events?: Record<string, RuntimeInstruction[]>
    | Array<{ id: string; on: string; name?: string; once?: boolean;
        when?: string; zone?: string; do: RuntimeInstruction[];
        [extra: string]: unknown }>;
  /** Developer-chosen lobby size (1-50); deploy syncs it. */
  multiplayer?: { enabled?: boolean; maxPlayers?: number;
    authority?: string; replicate?: unknown; tickRate?: number;
    interestRadius?: number; [extra: string]: unknown };
  save?: { enabled?: boolean; version?: number | string;
    include?: unknown; [extra: string]: unknown };
  [extra: string]: unknown;
}
type Sel = { kind: "platform" | "checkpoint" | "spawn" | "finish" | "object" | "trigger"; index: number } | null;

const OBJECT_TYPES: ObjType[] = ["box", "sphere", "cylinder", "cone", "tree", "house", "rock",
  "coin", "star", "npc", "enemy", "door", "sign", "cell", "station", "building",
  "island", "spike", "hammer", "crystal", "cloud", "ladder", "spring",
  "gate", "balloon"];
const TEXTURES: Texture[] = ["none", "grass", "brick", "wood", "stone", "metal", "water", "lava", "checker"];
const ANIM_KINDS: AnimKind[] = ["none", "spin", "bob", "move", "bounce", "swing"];
const ON_TOUCH: OnTouch[] = ["none", "collect", "damage", "heal", "win", "lose", "teleport", "message", "kill", "spring", "knockback"];
const TRIGGER_ACTIONS: OnTouch[] = ON_TOUCH;
const ICONS: Record<ObjType, string> = { box: "📦", sphere: "🔮", cylinder: "🛢️", cone: "🔺",
  tree: "🌲", house: "🏠", rock: "🪨", coin: "🪙", star: "⭐", npc: "🧑", enemy: "👾",
  door: "🚪", sign: "🪧", cell: "🌱", station: "🏪", building: "🏠",
  island: "🏝️", spike: "🔺", hammer: "🔨", crystal: "💎", cloud: "☁️",
  ladder: "🪜", spring: "🌀", gate: "⛩️", balloon: "🎈" };

let uidCounter = 0;
const uid = () => `obj-${Date.now().toString(36)}-${(++uidCounter).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

interface ObjDefault { sx: number; sy: number; sz: number; color: string; texture: Texture;
  solid: boolean; animation: SceneObject["animation"]; logic: SceneObject["logic"] }
const anim = (kind: AnimKind, axis: Axis = "x", distance = 2, speed = 1) => ({ kind, axis, distance, speed });
const logic = (onTouch: OnTouch, amount = 0, message = "", target = "") =>
  ({ onTouch, amount, message, target });
const OBJECT_DEFAULTS: Record<ObjType, ObjDefault> = {
  box:      { sx: 2, sy: 2, sz: 2, color: "#8b5cf6", texture: "none", solid: true, animation: anim("none"), logic: logic("none") },
  sphere:   { sx: 2, sy: 2, sz: 2, color: "#38bdf8", texture: "none", solid: true, animation: anim("none"), logic: logic("none") },
  cylinder: { sx: 2, sy: 3, sz: 2, color: "#94a3b8", texture: "metal", solid: true, animation: anim("none"), logic: logic("none") },
  cone:     { sx: 2, sy: 3, sz: 2, color: "#f97316", texture: "none", solid: true, animation: anim("none"), logic: logic("none") },
  tree:     { sx: 2.5, sy: 5, sz: 2.5, color: "#22c55e", texture: "grass", solid: true, animation: anim("none"), logic: logic("none") },
  house:    { sx: 6, sy: 5, sz: 6, color: "#b45309", texture: "brick", solid: true, animation: anim("none"), logic: logic("none") },
  rock:     { sx: 2.5, sy: 2, sz: 2.5, color: "#78716c", texture: "stone", solid: true, animation: anim("none"), logic: logic("none") },
  coin:     { sx: 1, sy: 1, sz: 0.3, color: "#fbbf24", texture: "metal", solid: false,
              animation: anim("spin", "y", 0, 120), logic: logic("collect", 10) },
  star:     { sx: 1.2, sy: 1.2, sz: 1.2, color: "#fde047", texture: "none", solid: false,
              animation: anim("bob", "y", 0.5, 1), logic: logic("collect", 50) },
  npc:      { sx: 1.2, sy: 2.2, sz: 1.2, color: "#60a5fa", texture: "none", solid: true,
              animation: anim("bob", "y", 0.15, 0.5), logic: logic("message", 0, "Hello, adventurer!") },
  enemy:    { sx: 1.5, sy: 1.8, sz: 1.5, color: "#ef4444", texture: "none", solid: false,
              animation: anim("move", "x", 4, 1), logic: logic("damage", 1) },
  door:     { sx: 2, sy: 3.5, sz: 0.5, color: "#92400e", texture: "wood", solid: false,
              animation: anim("none"), logic: logic("teleport", 0, "", "") },
  sign:     { sx: 1.6, sy: 1.8, sz: 0.3, color: "#a16207", texture: "wood", solid: false,
              animation: anim("none"), logic: logic("message", 0, "Welcome!") },
  cell:     { sx: 4, sy: 0.4, sz: 4, color: "#7c4a21", texture: "wood", solid: false,
              animation: anim("none"), logic: logic("none") },
  island:   { sx: 4, sy: 2.6, sz: 4, color: "#2f9e6e", texture: "grass", solid: false,
              animation: anim("none"), logic: logic("none") },
  spike:    { sx: 2, sy: 0.8, sz: 2, color: "#e2e8f0", texture: "metal", solid: false,
              animation: anim("none"), logic: logic("kill", 0, "Spikes!") },
  hammer:   { sx: 1.7, sy: 1.5, sz: 1.7, color: "#991b1b", texture: "metal", solid: false,
              animation: anim("swing", "z", 3.6, 3), logic: logic("knockback", 12, "Hammer hit!") },
  crystal:  { sx: 0.8, sy: 1.6, sz: 0.8, color: "#2dd4bf", texture: "none", solid: false,
              animation: anim("bob", "y", 0.25, 0.8), logic: logic("none") },
  cloud:    { sx: 3, sy: 1, sz: 2, color: "#eaf4fc", texture: "none", solid: false,
              animation: anim("move", "x", 2.2, 0.5), logic: logic("none") },
  ladder:   { sx: 1.2, sy: 4, sz: 0.4, color: "#8a5a2b", texture: "wood", solid: false,
              animation: anim("none"), logic: logic("none") },
  spring:   { sx: 1.4, sy: 0.5, sz: 1.4, color: "#f59e0b", texture: "metal", solid: false,
              animation: anim("none"), logic: logic("spring", 11) },
  gate:     { sx: 4, sy: 4, sz: 0.6, color: "#c9a227", texture: "none", solid: false,
              animation: anim("none"), logic: logic("none") },
  balloon:  { sx: 1.6, sy: 2.4, sz: 1.6, color: "#ef4444", texture: "none", solid: false,
              animation: anim("bob", "y", 0.4, 0.6), logic: logic("none") },
  station:  { sx: 6, sy: 5, sz: 5, color: "#f59e0b", texture: "wood", solid: true,
              animation: anim("none"), logic: logic("none") },
  building: { sx: 8, sy: 6, sz: 7, color: "#b91c1c", texture: "wood", solid: true,
              animation: anim("none"), logic: logic("none") },
};
type ObjOver = Partial<Omit<SceneObject, "animation" | "logic">> & {
  animation?: Partial<SceneObject["animation"]>; logic?: Partial<SceneObject["logic"]> };
function makeObject(type: ObjType, x: number, y: number, z: number, over: ObjOver = {}): SceneObject {
  const d = OBJECT_DEFAULTS[type];
  const { sign, paint, accent, goods, role, visual, color2, cycle,
    crumble, climb, parcel, localId, stationId, stationRole,
    profile } = over;
  return { id: over.id ?? uid(), type, x, y, z,
    ...(sign !== undefined ? { sign } : {}),
    ...(paint !== undefined ? { paint } : {}),
    ...(accent !== undefined ? { accent } : {}),
    ...(goods !== undefined ? { goods } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(visual !== undefined ? { visual } : {}),
    ...(color2 !== undefined ? { color2 } : {}),
    ...(cycle !== undefined ? { cycle } : {}),
    ...(crumble !== undefined ? { crumble } : {}),
    ...(climb !== undefined ? { climb } : {}),
    ...(parcel !== undefined ? { parcel } : {}),
    ...(localId !== undefined ? { localId } : {}),
    ...(stationId !== undefined ? { stationId } : {}),
    ...(stationRole !== undefined ? { stationRole } : {}),
    ...(profile !== undefined ? { profile } : {}),
    sx: over.sx ?? d.sx, sy: over.sy ?? d.sy, sz: over.sz ?? d.sz,
    rotY: over.rotY ?? 0, color: over.color ?? d.color,
    texture: over.texture ?? d.texture, solid: over.solid ?? d.solid,
    animation: { ...d.animation, ...over.animation },
    logic: { ...d.logic, ...over.logic } };
}
/** Object resting on a surface whose top is at groundTop (y = object centre). */
const onGround = (type: ObjType, x: number, groundTop: number, z: number, over: ObjOver = {}, hover = 0) =>
  makeObject(type, x, groundTop + (over.sy ?? OBJECT_DEFAULTS[type].sy) / 2 + hover, z, over);

/* ------------------------------------------------------------ templates */
const API = "https://gameverse-api.vid0.workers.dev";
function baseScene(over: Partial<Scene> = {}): Scene {
  const { sky, rules, ...rest } = over;
  return { format: "3d", version: 4, spawn: { x: 0, y: 11, z: -2 }, platforms: [],
    checkpoints: [], finish: null, voidY: -20, objects: [], triggers: [],
    ...rest,
    sky: { color: "#87ceeb", fog: 90, ...sky },
    rules: { winCondition: "finish", lives: 3, timerSec: 0, scoreTarget: 100, ...rules } };
}

/* ------------------------------------------- growGrid template (Farm) */
const FARM_CROPS: GrowItemKind[] = [
  { id: "carrot",     name: "Carrot",     seedPrice: 10,  sellPrice: 18,  growthSec: 180, yield: 3, color: "#f97316", unlockLevel: 1 },
  { id: "potato",     name: "Potato",     seedPrice: 15,  sellPrice: 28,  growthSec: 240, yield: 3, color: "#b45309", unlockLevel: 2 },
  { id: "tomato",     name: "Tomato",     seedPrice: 25,  sellPrice: 48,  growthSec: 300, yield: 4, color: "#dc2626", unlockLevel: 3 },
  { id: "wheat",      name: "Wheat",      seedPrice: 20,  sellPrice: 42,  growthSec: 360, yield: 5, color: "#eab308", unlockLevel: 4 },
  { id: "corn",       name: "Corn",       seedPrice: 35,  sellPrice: 70,  growthSec: 420, yield: 3, color: "#facc15", unlockLevel: 5 },
  { id: "cabbage",    name: "Cabbage",    seedPrice: 45,  sellPrice: 95,  growthSec: 480, yield: 2, color: "#22c55e", unlockLevel: 6 },
  { id: "strawberry", name: "Strawberry", seedPrice: 60,  sellPrice: 140, growthSec: 600, yield: 4, color: "#ec4899", unlockLevel: 7 },
  { id: "pumpkin",    name: "Pumpkin",    seedPrice: 90,  sellPrice: 220, growthSec: 720, yield: 2, color: "#ea580c", unlockLevel: 8 },
  { id: "sunflower",  name: "Sunflower",  seedPrice: 110, sellPrice: 280, growthSec: 840, yield: 3, color: "#f59e0b", unlockLevel: 9 },
  { id: "watermelon", name: "Watermelon", seedPrice: 150, sellPrice: 400, growthSec: 960, yield: 2, color: "#16a34a", unlockLevel: 10 },
];
/** Farm template: a game declaring the generic growGrid system —
 *  ground, house, trees, 12 cells, buy/sell stations, building plus
 *  scene.systems.growGrid. Open-ended: no finish gate (validate()
 *  exempts enabled-system scenes). */
function farmScene(): Scene {
  const groundTop = 10; // platform y 8.8 + h 1.2
  const plotPos: Array<{ id: string; x: number; y: number; z: number }> = [];
  for (const z of [-6, 0, 6]) for (const x of [-9, -3, 3, 9])
    plotPos.push({ id: `plot-${plotPos.length + 1}`, x, y: groundTop, z });
  // Interaction points in front of the buildings (toward the field), so the
  // player can stand on them; the buildings themselves sit at z = 12.
  const shop = { x: -14, y: groundTop, z: 8 };
  const market = { x: 14, y: groundTop, z: 8 };
  return baseScene({
    spawn: { x: 0, y: 11, z: -17 },
    platforms: [{ x: 0, y: 8.8, z: 0, w: 44, d: 44, h: 1.2, color: "#3f9e4d" }],
    checkpoints: [],
    finish: null,
    voidY: -20,
    sky: { color: "#7dd3fc", fog: 140 },
    rules: { winCondition: "finish", lives: 99, timerSec: 0, scoreTarget: 100 },
    systems: { growGrid: { enabled: true, legacySaveKey: "farm",
      labels: { owner: "Mehedi" },
      currencyName: "Farm Coins", startingCoins: 500,
      cells: plotPos,
      stations: { primary: { ...shop, role: "primary", sign: "STORE" },
        sell: { ...market, role: "sell", sign: "SELL STORE" } },
      itemKinds: FARM_CROPS.map((c) => ({ ...c })) } },
    interactions: { version: 1, focus: { mode: "nearest", maxVertical: 4.5 },
      interactables: [
        { id: "farm-cell", kind: "cell", source: "systems.growGrid.cells",
          ownLandOnly: true, idField: "localId", radius: 2.8, priority: 0, states: [
            { when: "locked", action: "system.grow.unlock", icon: "coin",
              label: "Unlock {count} plots for {price}", badge: "{price}" },
            { when: "empty.server", action: "system.grow.plant", icon: "sprout", label: "Plant seed" },
            { when: "empty", action: "system.grow.prepare", icon: "hoe", label: "Prepare soil" },
            { when: "prepared", action: "system.grow.plant", icon: "sprout", label: "Plant seed" },
            { when: "ready", action: "system.grow.harvest", icon: "basket", label: "Harvest" },
            { when: "planted.unwatered.server", action: "system.grow.boost", icon: "watering", label: "Water crop" },
            { when: "planted.unwatered", action: "system.grow.boost", icon: "watering", label: "Water crop" },
            { when: "growing", action: "system.grow.inspect", icon: "sprout",
              label: "Growing {pct}%", badge: "{pct}%" } ] },
        { id: "seed-store", kind: "station", point: shop, radius: 3.2, priority: 0,
          action: "system.grow.openStation", icon: "store", label: "STORE - buy seeds" },
        { id: "sell-store", kind: "station", point: market, radius: 3.2, priority: 0,
          action: "system.grow.openStation", icon: "basket", label: "SELL STORE - sell crops" } ] },
    objects: [
      onGround("house", -14, groundTop, -12, { id: "farm-house" }),
      onGround("building", 14, groundTop, -12, { id: "farm-barn" }),
      onGround("station", shop.x, groundTop, 12,
        { id: "farm-shop", role: "primary", sign: "STORE" }),
      onGround("station", market.x, groundTop, 12,
        { id: "farm-market", role: "sell", sign: "SELL STORE",
          color: "#16a34a" }),
      ...plotPos.map((pl) => onGround("cell", pl.x, groundTop, pl.z, { id: pl.id })),
      onGround("tree", -19, groundTop, -18), onGround("tree", 19, groundTop, -18),
      onGround("tree", -19, groundTop, 0), onGround("tree", 19, groundTop, 0),
      onGround("tree", -19, groundTop, 18), onGround("tree", 19, groundTop, 18),
      onGround("tree", -6, groundTop, -18), onGround("tree", 6, groundTop, -18),
      onGround("sign", 2, groundTop, -15,
        { logic: { message: "Welcome to your farm! Buy seeds at the shop, sell crops at the market." } }),
    ],
  });
}
/** Runtime template: a generic declarative game program
 *  (scene.runtime) — entities with components (NPC/enemy/vehicle),
 *  projectile prefab, terrain + streaming, input actions bound to
 *  engine control events, HUD elements, quest, dialogue, economy,
 *  event instructions, multiplayer (developer lobby size) and save.
 *  The app runs the declarations; it knows no genre or rules. */
function runtimeScene(): Scene {
  return baseScene({
    spawn: { x: 0, y: 11, z: -12 },
    platforms: [{ x: 0, y: 8.8, z: 0, w: 40, d: 40, h: 1.2, color: "#3f9e4d" }],
    checkpoints: [{ x: 0, y: 11, z: 0 }],
    finish: null,
    voidY: -20,
    sky: { color: "#7dd3fc", fog: 140 },
    rules: { winCondition: "collect_all", lives: 3, timerSec: 0, scoreTarget: 100 },
    objects: [
      onGround("npc", 2, 10, -4, { id: "guide",
        logic: { message: "Welcome! Talk to me to start your quest." } }),
      onGround("enemy", -6, 10, 6, { id: "guard",
        animation: { kind: "move", axis: "x", distance: 6, speed: 1.2 },
        logic: { onTouch: "damage", amount: 1 } }),
      onGround("box", 7, 10, 2, { id: "cart", sx: 2.4, sy: 1.4, sz: 3.6,
        color: "#b45309", texture: "wood" }),
      onGround("house", -12, 10, -10, { id: "village-house" }),
      onGround("tree", 12, 10, -8), onGround("tree", -14, 10, 8),
      onGround("tree", 14, 10, 12),
      onGround("sign", 2, 10, -10,
        { logic: { message: "Runtime template: quest, dialogue, vehicle and projectile are declared in scene.runtime." } }),
    ],
    runtime: {
      version: 1, enabled: true,
      capabilities: ["entities", "quests", "dialogues", "vehicles",
        "projectiles", "economy", "multiplayer", "save"],
      variables: { score: 0, wave: 1, gateOpen: false },
      formulas: { damage: "10 + wave * 2",
        lowHealth: "player.health < 25" },
      player: { health: { current: 100, max: 100, regen: 1 },
        stamina: 50, inventory: [{ id: "key", count: 1 }],
        currencies: { coins: 25 }, tags: ["hero"] },
      entities: [
        { id: "guide", name: "Guide", tags: ["npc", "quest"],
          transform: { position: { x: 2, y: 10, z: -4 } },
          components: {
            render: { model: "assets/guide.glb" },
            animation: { clip: "wave", speed: 1.2, loop: true },
            ai: { mode: "patrol", speed: 2.5, vision: 18 },
            health: { current: 80, max: 80 },
            network: { replicate: ["position", "health"],
              authority: "server" },
            save: { enabled: true, fields: ["health"] } } },
        { id: "guard", name: "Guard", tags: ["enemy"],
          transform: { position: { x: -6, y: 10, z: 6 } },
          components: {
            render: { model: "assets/guard.glb" },
            physics: { solid: true, mass: 70, gravityScale: 1 },
            ai: { mode: "chase", speed: 3.4, vision: 20 },
            combat: { damage: 12, range: 2.2, cooldown: 1.1 },
            animation: { clip: "run", speed: 1.6 },
            audio: { hit: "assets/hit.ogg" },
            vfx: { hit: "spark" } } },
        { id: "cart", name: "Cart", tags: ["vehicle"],
          transform: { position: { x: 7, y: 10, z: 2 } },
          components: {
            render: { model: "assets/cart.glb" },
            physics: { solid: true, mass: 240 },
            vehicle: { seats: 4, speed: 14 },
            animation: { clip: "idle", speed: 0.5 } } },
      ],
      prefabs: {
        arrow: { name: "Arrow", tags: ["projectile"],
          components: {
            render: { model: "assets/arrow.glb" },
            physics: { trigger: true, gravity: -9.8, speed: 28 },
            combat: { damage: 8 },
            animation: { clip: "spin", speed: 720 } } },
      },
      zones: [{ id: "village", name: "Village", tags: ["safe"],
        transform: { position: { x: 0, y: 10, z: 0 } }, radius: 24 }],
      terrain: {
        heightfield: { width: 3, depth: 3, cellSize: 4,
          heights: [[0, 0.2, 0], [0.1, 0.4, 0.1], [0, 0.2, 0]] },
        streaming: { enabled: true, cellSize: 32, loadRadius: 262,
          unloadRadius: 326, maxCells: 512 } },
      inputActions: [
        { id: "interact", control: "context", trigger: "pressed",
          when: "nearEntity('guide')", label: "Talk", icon: "chat",
          do: [{ op: "dialogue", dialogue: "guide-talk" },
            { op: "questStart", quest: "first-steps" }] },
        { id: "shoot", control: "context", trigger: "pressed",
          when: "hasItem('bow')", label: "Shoot", icon: "target",
          do: [{ op: "projectile", prefab: "arrow", speed: 28 }] },
        { id: "drive", control: "context", trigger: "pressed",
          when: "nearEntity('cart')", label: "Drive", icon: "cart",
          do: [{ op: "vehicleEnter", vehicle: "cart" }] },
        { id: "jump-cheer", control: "jump", trigger: "pressed",
          do: [{ op: "emit", event: "jumped" },
            { op: "score", amount: 1 }] },
        { id: "run-dust", control: "run", trigger: "held",
          do: [{ op: "vfx", name: "dust" }] },
      ],
      hud: { elements: [
        { id: "health", kind: "bar", label: "Health",
          value: "player.health", max: 100, anchor: "top-left",
          visibleWhen: "player.health > 0" },
        { id: "coins", kind: "counter", label: "Coins",
          value: "currencies.coins", anchor: "top-right", icon: "coin" },
        { id: "quest", kind: "chip", label: "First Steps",
          anchor: "top-center" },
        { id: "hint", kind: "text", label: "Talk to the guide",
          anchor: "bottom-center" },
      ] },
      quests: [{ id: "first-steps", title: "First Steps",
        description: "Talk to the guide, then reach the gate.",
        objectives: [{ id: "talk", label: "Talk to the guide", target: 1 }],
        rewards: [{ op: "give", item: "potion", count: 1 },
          { op: "score", amount: 50 }] }],
      dialogues: [{ id: "guide-talk", title: "Guide", nodes: [
        { id: "start", speaker: "Guide", text: "Welcome, traveller.",
          choices: [{ label: "Start quest", next: "accept",
            do: [{ op: "questAdvance", quest: "first-steps" }] }] },
        { id: "accept", speaker: "Guide", text: "Good luck out there." },
      ] }],
      economy: {
        currencies: [{ id: "coins", name: "Coins", symbol: "C",
          starting: 25 }],
        items: [{ id: "potion", name: "Potion", price: 10 },
          { id: "key", name: "Key", price: 0 }],
        shops: [{ id: "village-shop", name: "Village Shop",
          currency: "coins", items: ["potion"] }] },
      events: {
        onStart: [{ op: "message", text: "Welcome!" },
          { op: "set", path: "variables.wave", value: 1 },
          { op: "save" }],
        onUpdate: [{ op: "if", condition: "player.health < 25",
          then: [{ op: "hud", element: "health" }] }],
        onQuestComplete: [{ op: "questComplete", quest: "first-steps" },
          { op: "win" }],
      },
      multiplayer: { enabled: true, maxPlayers: 12, authority: "server",
        replicate: ["entities", "player.health"], tickRate: 20,
        interestRadius: 120 },
      save: { enabled: true, version: 1,
        include: ["player", "variables", "quests", "entities"] },
    },
  });
}
const TEMPLATES: Record<string, () => Scene> = {
  Farm: farmScene,
  Runtime: runtimeScene,
  Parkour: () => baseScene({
    platforms: [
      { x: 0, y: 8.8, z: 0, w: 9, d: 9, h: 1.2, color: "#7c3aed" },
      { x: 0, y: 9.3, z: 9, w: 5, d: 5, h: 1.2, color: "#2563eb" },
      { x: 5, y: 9.8, z: 16, w: 5, d: 5, h: 1.2, color: "#0891b2" },
      { x: 0, y: 10.3, z: 24, w: 6, d: 6, h: 1.2, color: "#16a34a" }],
    checkpoints: [{ x: 0, y: 11.5, z: 9 }],
    finish: { x: 0, y: 10.3, z: 24, w: 4, d: 4, h: 3, color: "#f59e0b" },
    objects: [
      onGround("coin", 0, 10, 4.5, {}, 1), onGround("coin", 0, 10.5, 9, {}, 1),
      onGround("coin", 2.5, 11, 12.5, {}, 1), onGround("star", 5, 11, 16, {}, 1.2),
      onGround("sign", -3, 10, -2, { logic: { message: "Jump across to the finish!" } })],
    rules: { winCondition: "finish", lives: 3, timerSec: 120, scoreTarget: 100 } }),
  "Collect Coins": () => baseScene({
    platforms: [
      { x: 0, y: 8.8, z: 0, w: 10, d: 10, h: 1.2, color: "#16a34a" },
      { x: 0, y: 8.8, z: 14, w: 10, d: 12, h: 1.2, color: "#0891b2" },
      { x: 10, y: 9.3, z: 14, w: 6, d: 6, h: 1.2, color: "#2563eb" },
      { x: -10, y: 9.3, z: 14, w: 6, d: 6, h: 1.2, color: "#7c3aed" }],
    checkpoints: [{ x: 0, y: 11, z: 10 }],
    objects: [
      ...[-4, -2, 0, 2, 4].map((x) => onGround("coin", x, 10, 2, {}, 0.8)),
      ...[10, 13, 16, 19].map((z) => onGround("coin", 0, 10, z, {}, 0.8)),
      onGround("coin", 10, 10.5, 14, {}, 0.8), onGround("coin", -10, 10.5, 14, {}, 0.8),
      onGround("star", 10, 10.5, 11, {}, 1), onGround("star", -10, 10.5, 17, {}, 1),
      onGround("enemy", 0, 10, 14, { animation: { kind: "move", axis: "x", distance: 6, speed: 1.2 } }),
      onGround("sign", -3, 10, -3, { logic: { message: "Collect every coin and star!" } })],
    triggers: [{ x: 0, y: 11, z: 8, r: 3, action: "message", message: "Watch out for the enemy!" }],
    rules: { winCondition: "collect_all", lives: 3, timerSec: 90, scoreTarget: 170 } }),
  "Adventure Map": () => baseScene({
    spawn: { x: 0, y: 11, z: -14 },
    platforms: [
      { x: 0, y: 8.8, z: 0, w: 36, d: 36, h: 1.2, color: "#16a34a" },
      { x: 0, y: 10, z: 20, w: 8, d: 8, h: 1.2, color: "#b45309" }],
    checkpoints: [{ x: 0, y: 11, z: 0 }],
    finish: { x: 0, y: 11.2, z: 20, w: 4, d: 4, h: 3, color: "#f59e0b" },
    objects: [
      onGround("tree", -12, 10, -10), onGround("tree", 12, 10, -6), onGround("tree", -14, 10, 6),
      onGround("tree", 14, 10, 10), onGround("tree", -8, 10, 14),
      onGround("house", -10, 10, -2), onGround("house", 11, 10, 4, { rotY: -90 }),
      onGround("rock", 6, 10, -12), onGround("rock", -6, 10, 8), onGround("rock", 8, 10, 14),
      onGround("npc", 2, 10, -8, { logic: { message: "The door leads to the finish hill!" } }),
      onGround("enemy", 0, 10, 6, { animation: { kind: "move", axis: "x", distance: 8, speed: 1 } }),
      onGround("door", 0, 10, 16, { id: "adventure-door-in",
        logic: { onTouch: "teleport", target: "adventure-door-out" } }),
      onGround("door", -2.5, 11.2, 20, { id: "adventure-door-out",
        logic: { onTouch: "message", message: "You made it to the finish hill!" } }),
      onGround("sign", 2, 10, -13, { logic: { message: "Welcome to Adventure Map!" } }),
      onGround("coin", -4, 10, -4, {}, 0.8), onGround("coin", 4, 10, 0, {}, 0.8),
      onGround("coin", -4, 10, 12, {}, 0.8), onGround("star", 0, 11.2, 17.5, {}, 1)],
    triggers: [{ x: 0, y: 11, z: -8, r: 4, action: "message", message: "Talk to the villager." }],
    sky: { color: "#7dd3fc", fog: 120 },
    rules: { winCondition: "finish", lives: 5, timerSec: 0, scoreTarget: 100 } }),
  Obby: () => baseScene({
    platforms: [
      { x: 0, y: 8.8, z: 0, w: 8, d: 8, h: 1.2, color: "#ef4444" },
      { x: 0, y: 9.3, z: 8, w: 5, d: 5, h: 1.2, color: "#f97316" },
      { x: -5, y: 9.8, z: 15, w: 5, d: 5, h: 1.2, color: "#eab308" },
      { x: 0, y: 10.3, z: 22, w: 5, d: 5, h: 1.2, color: "#22c55e" },
      { x: 5, y: 10.8, z: 29, w: 5, d: 5, h: 1.2, color: "#06b6d4" },
      { x: 0, y: 11.3, z: 36, w: 7, d: 7, h: 1.2, color: "#8b5cf6" }],
    checkpoints: [{ x: 0, y: 11.5, z: 8 }, { x: 0, y: 12.5, z: 22 }],
    finish: { x: 0, y: 11.3, z: 36, w: 4, d: 4, h: 3, color: "#f59e0b" },
    objects: [
      onGround("box", 0, 10.5, 8, { sx: 5, sy: 0.4, sz: 1.5, color: "#dc2626", texture: "lava",
        solid: false, logic: { onTouch: "damage", amount: 1 } }),
      onGround("box", -5, 11, 15, { sx: 3, sy: 0.4, sz: 3, color: "#0ea5e9", texture: "water",
        solid: false, logic: { onTouch: "heal", amount: 1 } }),
      onGround("box", 5, 12, 29, { sx: 2, sy: 1, sz: 2, color: "#f8fafc", texture: "checker" }),
      onGround("cone", 0, 11.5, 22), onGround("sphere", 2, 12.5, 34, { animation: { kind: "bounce", axis: "y", distance: 1.5, speed: 2 } }),
      onGround("enemy", 0, 11.5, 24, { animation: { kind: "move", axis: "z", distance: 3, speed: 1.4 } }),
      onGround("coin", 0, 10, 4, {}, 1), onGround("coin", -2.5, 11, 18.5, {}, 1),
      onGround("coin", 2.5, 12, 25.5, {}, 1), onGround("star", 0, 12.5, 33, {}, 1.2),
      onGround("sign", -2.5, 10, -2, { logic: { message: "Avoid the lava!" } })],
    sky: { color: "#312e81", fog: 45 },
    rules: { winCondition: "finish", lives: 5, timerSec: 180, scoreTarget: 100 } }),
  Empty: () => baseScene({
    platforms: [{ x: 0, y: 8.8, z: 0, w: 12, d: 12, h: 1.2, color: "#64748b" }],
    finish: { x: 0, y: 10, z: 4, w: 4, d: 4, h: 3, color: "#f59e0b" } }),
};
const template = (): Scene => TEMPLATES.Parkour();
const clone = (s: Scene): Scene => JSON.parse(JSON.stringify(s)) as Scene;
/** Wire form sent on deploy/export: v4 fields only, finish omitted when absent. */
const serialize = (s: Scene) => ({ ...s, version: 4 as const, finish: s.finish ?? undefined,
  systems: s.systems ?? undefined, interactions: s.interactions ?? undefined,
  runtime: s.runtime ?? undefined });
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T =>
  (typeof v === "string" && (list as readonly string[]).includes(v) ? v as T : d);
const hex = (v: unknown, d: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : d);

/* ------------------------------------------------------- normalize/migrate */
/** Accepts v3 (no version/objects/triggers/rules/sky) and v4; always returns
 *  a v4 scene with defaults filled. Unknown fields (incl. any controls/hud/
 *  input) are dropped — only contract fields survive, incl.
 *  scene.systems (legacy farming/eggsteal alias into it). */
/** Generic declarative systems (scene.systems): game concepts are
 *  declared through growGrid/carryQuest, never as bespoke platform
 *  fields. Legacy scene.farming/eggsteal imports are aliased to
 *  systems.growGrid/carryQuest here so load -> edit -> save/export/
 *  deploy always carries the generic form, declarations preserved
 *  (incl. flexible nested extras: shape/premium/tier, guardSpeed/
 *  guardCount, station sign/paint/accent/goods/role/visual). */
const PROTECTED_DECL_KEYS = new Set([
  "character", "characters", "playercharacter", "playermodel", "boy", "girl",
  "model", "rig", "movement", "controller", "charactercontroller", "avatar",
  "speed", "walkspeed", "runspeed", "sprintspeed", "movespeed",
  "movementspeed", "playerspeed", "characterspeed", "jump", "jumppower",
  "jumpheight", "jumpvelocity", "gravity", "gravityscale", "animation",
  "animations", "animationlibrary", "controls", "control", "hud", "joystick",
  "buttons", "button", "input", "hudcontrols", "hudlayout", "controlbuttons",
  "controlscheme", "touchcontrols", "mobilecontrols", "uicontrols",
  "buttonlayout", "joystickbutton", "jumpbutton", "camerabutton",
  "cameracontrols", "chatbutton", "settingsbutton", "inputmapping",
  "inputbindings", "keybindings",
]);
/** Deep-sanitize a flexible nested declaration: capped depth/keys/
 *  arrays/strings, no HTML, protected/control keys dropped. */
function sanitizeDeclarative(v: unknown, depth = 6,
    allowDeclKeys = false): unknown {
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v)
    ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  if (typeof v === "string") return v.replace(/[<>\u0000-\u001f\u007f]/g, "")
    .slice(0, 256);
  if (depth <= 0) return undefined;
  if (Array.isArray(v)) return v.slice(0, 1000)
    .map((item) => sanitizeDeclarative(item, depth - 1, allowDeclKeys))
    .filter((item) => item !== undefined);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(v as Record<string, unknown>)
      .slice(0, 32)) {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(key)) continue;
      if (!allowDeclKeys
        && PROTECTED_DECL_KEYS.has(key.toLowerCase().replace(/[_-]/g, "")))
        continue;
      const clean = sanitizeDeclarative(val, depth - 1, allowDeclKeys);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  return undefined;
}
/** Sanitized extra fields of a declaration record (known keys handled
 *  by the caller), so game-declared extras survive Studio round-trips. */
function declExtras(o: Record<string, unknown>, known: readonly string[]):
    Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(o)) {
    if (known.includes(key)) continue;
    const clean = sanitizeDeclarative({ [key]: val }) as
      Record<string, unknown>;
    if (clean[key] !== undefined) out[key] = clean[key];
  }
  return out;
}
const declLabels = (v: unknown): Record<string, unknown> | undefined => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  // Nested display declarations (station labels, daily tasks, tutorial,
  // ...) preserved; label names may reuse concept words (input, ...).
  const out = sanitizeDeclarative(v, 6, true) as Record<string, unknown>;
  return Object.keys(out).length ? out : undefined;
};
const declStateKeys = (v: unknown): Record<string, string> | undefined => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(v as Record<string, unknown>)
    .slice(0, 32)) {
    if (/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(key) && typeof val === "string"
      && val) out[key] = val.slice(0, 64);
  }
  return Object.keys(out).length ? out : undefined;
};
const declSaveKey = (v: unknown): string | undefined =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v)
    ? v : undefined;
/** Station point lookup in either stations shape (map or array). */
function stationPoint(stations: GrowGridConfig["stations"] | undefined,
    names: string[]): StationPoint | undefined {
  if (!stations) return undefined;
  if (Array.isArray(stations)) {
    return stations.find((s) => names.includes(s.role ?? "")
      || names.includes(s.id ?? ""));
  }
  for (const name of names) if (stations[name]) return stations[name];
  return undefined;
}

/** Sanitize systems.growGrid (or legacy scene.farming) so it survives
 *  load -> edit -> save/export/deploy without stripping declarations. */
function normalizeGrowGrid(raw: unknown): GrowGridConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const pt = (v: unknown): Point => {
    const q = (v ?? {}) as Record<string, unknown>;
    return { x: num(q.x), y: num(q.y), z: num(q.z) };
  };
  const station = (v: unknown): StationPoint => {
    const q = (v ?? {}) as Record<string, unknown>;
    return { ...pt(q),
      ...declExtras(q, ["x", "y", "z", "id", "role", "sign", "paint",
        "accent", "goods", "visual"]),
      ...(typeof q.id === "string" && q.id ? { id: q.id.slice(0, 64) } : {}),
      ...(typeof q.role === "string" && q.role
        ? { role: q.role.slice(0, 96) } : {}),
      ...(typeof q.sign === "string" && q.sign
        ? { sign: q.sign.slice(0, 96) } : {}),
      ...(typeof q.paint === "string" && q.paint
        ? { paint: q.paint.slice(0, 96) } : {}),
      ...(typeof q.accent === "string" && q.accent
        ? { accent: q.accent.slice(0, 96) } : {}),
      ...(Array.isArray(q.goods)
        ? { goods: q.goods.filter((g): g is string => typeof g === "string")
            .slice(0, 64).map((g) => g.slice(0, 64)) } : {}),
      ...(typeof q.visual === "string" && q.visual
        ? { visual: q.visual.slice(0, 96) } : {}) };
  };
  // cells: generic `cells`, legacy alias `plots`.
  const rawCells = Array.isArray(o.cells) ? o.cells
    : Array.isArray(o.plots) ? o.plots : [];
  const seenCells = new Set<string>();
  const cells = rawCells.slice(0, 1000).map((v, i) => {
    const q = (v ?? {}) as Record<string, unknown>;
    let id = typeof q.id === "string" && q.id ? q.id
      : typeof q.id === "number" ? String(q.id) : `cell-${i + 1}`;
    if (seenCells.has(id)) id = `${id}-${i + 1}`;
    seenCells.add(id);
    const parcel = typeof q.land === "number" ? q.land
      : typeof q.parcel === "number" ? q.parcel : undefined;
    return { ...declExtras(q, ["id", "x", "y", "z", "land", "parcel",
        "localId", "locked", "price", "group", "groupPrice"]),
      id, ...pt(q),
      ...(parcel !== undefined
        ? { land: Math.max(0, Math.min(49, Math.round(parcel))),
            parcel: Math.max(0, Math.min(49, Math.round(parcel))) } : {}),
      ...(typeof q.localId === "string" && q.localId
        ? { localId: q.localId } : {}),
      ...(typeof q.locked === "boolean" ? { locked: q.locked } : {}),
      ...(typeof q.price === "number"
        ? { price: Math.max(0, Math.round(q.price)) } : {}),
      // group/groupPrice MUST survive: stripping them (live v2.9.1)
      // broke one-side group unlock in app + server.
      ...(typeof q.group === "number"
        ? { group: Math.max(0, Math.min(99, Math.round(q.group))) } : {}),
      ...(typeof q.groupPrice === "number"
        ? { groupPrice: Math.max(0, Math.round(q.groupPrice)) } : {}) };
  });
  // itemKinds: generic `itemKinds`, legacy alias `crops`.
  const rawKinds = Array.isArray(o.itemKinds) ? o.itemKinds
    : Array.isArray(o.crops) ? o.crops : [];
  const seenKinds = new Set<string>();
  const itemKinds: GrowItemKind[] = [];
  rawKinds.slice(0, 50).forEach((v, i) => {
    const q = (v ?? {}) as Record<string, unknown>;
    const name = typeof q.name === "string" && q.name ? q.name
      : typeof q.id === "string" && q.id ? q.id : `item-${i + 1}`;
    let id = typeof q.id === "string" && q.id ? q.id
      : name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    if (seenKinds.has(id)) id = `${id}-${i + 1}`;
    seenKinds.add(id);
    itemKinds.push({ ...declExtras(q, ["id", "name", "seedPrice",
        "inputPrice", "sellPrice", "outputPrice", "growthSec",
        "durationSec", "yield", "outputYield", "color", "unlockLevel"]),
      id, name: name.slice(0, 64),
      seedPrice: Math.max(0, Math.round(num(q.seedPrice ?? q.inputPrice))),
      ...(q.inputPrice !== undefined
        ? { inputPrice: Math.max(0, Math.round(num(q.inputPrice))) } : {}),
      sellPrice: Math.max(0, Math.round(num(q.sellPrice ?? q.outputPrice))),
      ...(q.outputPrice !== undefined
        ? { outputPrice: Math.max(0, Math.round(num(q.outputPrice))) } : {}),
      growthSec: Math.min(604800, Math.max(1,
        num(q.growthSec ?? q.durationSec, 60))),
      ...(q.durationSec !== undefined
        ? { durationSec: Math.min(604800, Math.max(1, num(q.durationSec))) }
        : {}),
      yield: Math.min(100, Math.max(1,
        Math.round(num(q.yield ?? q.outputYield, 1)))),
      ...(q.outputYield !== undefined
        ? { outputYield: Math.min(100, Math.max(1,
            Math.round(num(q.outputYield, 1)))) } : {}),
      color: hex(q.color, "#22c55e"),
      unlockLevel: Math.min(99, Math.max(1,
        Math.round(num(q.unlockLevel, 1)))) });
  });
  // stations: generic map/array, legacy shop/market/decorStore points.
  let stations: GrowGridConfig["stations"];
  if (Array.isArray(o.stations)) {
    stations = o.stations.slice(0, 16).map(station);
  } else if (o.stations && typeof o.stations === "object") {
    stations = {};
    for (const [key, val] of Object.entries(
      o.stations as Record<string, unknown>).slice(0, 16)) {
      if (/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(key)) stations[key] = station(val);
    }
  } else {
    stations = {};
    for (const key of ["shop", "market", "decorStore"] as const) {
      if (o[key]) stations[key] = station(o[key]);
    }
  }
  // parcels: generic `parcels`, legacy `lands` + plotGroups/groups.
  const rawParcels = Array.isArray(o.parcels) ? o.parcels : [
    ...(Array.isArray(o.lands) ? o.lands : []),
    ...(Array.isArray(o.plotGroups) ? o.plotGroups
      : Array.isArray(o.groups) ? o.groups : []),
  ];
  const parcels = rawParcels.slice(0, 128).map((v, i) => {
    const q = (v ?? {}) as Record<string, unknown>;
    if (typeof q.group === "number"
      && (Array.isArray(q.cellIds) || Array.isArray(q.plotIds))) {
      const ids = (Array.isArray(q.cellIds) ? q.cellIds : q.plotIds) as unknown[];
      return { ...declExtras(q, ["group", "price", "cellIds", "plotIds"]),
        group: Math.max(0, Math.min(99, Math.round(q.group))),
        price: Math.max(0, Math.round(num(q.price))),
        cellIds: ids.filter((id) => typeof id === "string"
          || typeof id === "number").slice(0, 1000) };
    }
    return { ...declExtras(q, ["slot", "x", "y", "z", "boardId"]),
      slot: typeof q.slot === "number" ? Math.round(q.slot) : i,
      x: num(q.x), ...(typeof q.y === "number" ? { y: num(q.y) } : {}),
      z: num(q.z),
      boardId: typeof q.boardId === "string" && q.boardId
        ? q.boardId.slice(0, 64) : `board-parcel-${i}` };
  });
  const mp = (o.multiplayer ?? null) as Record<string, unknown> | null;
  const labels = declLabels(o.labels) ?? {};
  const legacySaveKey = declSaveKey(o.legacySaveKey);
  const legacyStateKeys = declStateKeys(o.legacyStateKeys);
  return { enabled: typeof o.enabled === "boolean" ? o.enabled : true,
    ...(legacySaveKey ? { legacySaveKey } : {}),
    ...(legacyStateKeys ? { legacyStateKeys } : {}),
    ...(typeof o.ownerName === "string" && o.ownerName
      ? { ownerName: o.ownerName.slice(0, 64) } : {}),
    ...(Object.keys(labels).length ? { labels } : {}),
    currencyName: typeof o.currencyName === "string" && o.currencyName.trim()
      ? o.currencyName.replace(/[<>\u0000-\u001f\u007f]/g, "").slice(0, 32)
      : "Coins",
    startingCoins: Math.min(100000, Math.max(0,
      Math.round(num(o.startingCoins, 500)))),
    ...(mp ? { multiplayer: {
      ...declExtras(mp, ["enabled", "maxPlayers", "lands", "parcels",
        "plotsPerLand", "cellsPerParcel"]),
      enabled: typeof mp.enabled === "boolean" ? mp.enabled : true,
      maxPlayers: Math.max(1, Math.min(50, Math.round(num(mp.maxPlayers, 6)))),
      ...(typeof (mp.lands ?? mp.parcels) === "number"
        ? { lands: Math.max(1, Math.min(50,
              Math.round(num(mp.lands ?? mp.parcels)))),
            parcels: Math.max(1, Math.min(50,
              Math.round(num(mp.lands ?? mp.parcels)))) } : {}),
      ...(typeof (mp.plotsPerLand ?? mp.cellsPerParcel) === "number"
        ? { plotsPerLand: Math.max(1, Math.min(128,
              Math.round(num(mp.plotsPerLand ?? mp.cellsPerParcel)))),
            cellsPerParcel: Math.max(1, Math.min(128,
              Math.round(num(mp.plotsPerLand ?? mp.cellsPerParcel)))) }
        : {}),
    } } : {}),
    ...(parcels.length ? { parcels } : {}),
    cells, stations, itemKinds };
}

/** Sanitize systems.carryQuest (or legacy scene.eggsteal) through
 *  load/import/deploy (strip = broken game). Deep-sanitize caps,
 *  flexible nested extras preserved. */
function normalizeCarryQuest(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const pt = (v: unknown) => { const q = (v ?? {}) as Record<string, unknown>;
    return { x: num(q.x), y: num(q.y), z: num(q.z) }; };
  const str = (v: unknown, d: string) => typeof v === "string" && v
    ? v.replace(/[<>\u0000-\u001f\u007f]/g, "").slice(0, 64) : d;
  const arr = (v: unknown, max: number) => Array.isArray(v) ? v.slice(0, max) : [];
  const hub = (o.safeZone ?? o.hub ?? {}) as Record<string, unknown>;
  const reb = (o.reset ?? o.rebirth ?? null) as Record<string, unknown> | null;
  const labels = declLabels(o.labels);
  const legacySaveKey = declSaveKey(o.legacySaveKey);
  const legacyStateKeys = declStateKeys(o.legacyStateKeys);
  return { enabled: o.enabled !== false,
    ...(legacySaveKey ? { legacySaveKey } : {}),
    ...(legacyStateKeys ? { legacyStateKeys } : {}),
    ...(labels ? { labels } : {}),
    currencyName: str(o.currencyName, "Coins").slice(0, 32),
    startingCoins: Math.min(100000, Math.max(0,
      Math.round(num(o.startingCoins, 100)))),
    safeZone: { ...declExtras(hub, ["x", "y", "z", "r", "radius"]),
      ...pt(hub),
      r: Math.min(200, Math.max(2, num(hub.r ?? hub.radius, 10))) },
    zones: arr(o.zones, 8).map((v, i) => { const q = (v ?? {}) as Record<string, unknown>;
      return { ...declExtras(q, ["id", "name", "minZ", "maxZ", "unlockCost",
          "eggWeights", "variantWeights", "guardSpeed", "guardCount",
          "agentSpeed", "agentCount"]),
        id: str(q.id, `zone${i}`), name: str(q.name, "Zone"),
        minZ: num(q.minZ), maxZ: num(q.maxZ),
        unlockCost: Math.max(0, Math.round(num(q.unlockCost))),
        ...(typeof (q.guardSpeed ?? q.agentSpeed) === "number"
          ? { guardSpeed: Math.min(20, Math.max(0,
                num(q.guardSpeed ?? q.agentSpeed))),
              agentSpeed: Math.min(20, Math.max(0,
                num(q.guardSpeed ?? q.agentSpeed))) } : {}),
        ...(typeof (q.guardCount ?? q.agentCount) === "number"
          ? { guardCount: Math.min(32, Math.max(0,
                Math.round(num(q.guardCount ?? q.agentCount)))),
              agentCount: Math.min(32, Math.max(0,
                Math.round(num(q.guardCount ?? q.agentCount)))) } : {}),
        eggWeights: arr(q.eggWeights ?? q.variantWeights, 8)
          .map((w) => Math.max(0, num(w))),
        variantWeights: arr(q.variantWeights ?? q.eggWeights, 8)
          .map((w) => Math.max(0, num(w))) }; }),
    sources: arr(o.sources ?? o.nests, 64).map((v, i) => {
      const q = (v ?? {}) as Record<string, unknown>;
      return { ...declExtras(q, ["id", "zone", "zoneId", "x", "y", "z"]),
        id: str(q.id, `source${i}`), zone: str(q.zone ?? q.zoneId, ""),
        ...pt(q) }; }),
    agents: arr(o.agents ?? o.guards, 32).map((v, i) => {
      const q = (v ?? {}) as Record<string, unknown>;
      return { ...declExtras(q, ["id", "zone", "zoneId", "archetype", "x",
          "y", "z", "patrol", "pace", "vision", "catchR", "catchRadius"]),
        id: str(q.id, `a${i}`), zone: str(q.zone ?? q.zoneId, ""),
        archetype: str(q.archetype, "chaser"), ...pt(q),
        patrol: arr(q.patrol, 8).map((w) => Array.isArray(w)
          ? [num(w[0]), num(w[1])] : [num(q.x), num(q.z)]),
        pace: Math.min(9, Math.max(0.5, num(q.pace, 3.4))),
        vision: Math.min(60, Math.max(4, num(q.vision, 18))),
        catchR: Math.min(3, Math.max(0.6,
          num(q.catchR ?? q.catchRadius, 1.3))) }; }),
    variants: arr(o.variants ?? o.rarities, 8).map((v, i) => {
      const q = (v ?? {}) as Record<string, unknown>;
      return { ...declExtras(q, ["id", "name", "color", "weight",
          "speedPenalty", "hatchSec", "durationSec", "transformSec",
          "sellValue", "outputValue", "petIncome", "income", "yieldRate"]),
        id: str(q.id, `v${i}`), name: str(q.name, "Variant"),
        color: hex(q.color, "#ffffff"), weight: Math.max(0, num(q.weight, 1)),
        speedPenalty: Math.min(0.6, Math.max(0, num(q.speedPenalty, 0.1))),
        hatchSec: Math.min(604800, Math.max(1,
          num(q.hatchSec ?? q.durationSec ?? q.transformSec, 30))),
        ...(q.transformSec !== undefined
          ? { transformSec: Math.min(604800, Math.max(1,
              num(q.transformSec, 30))) } : {}),
        sellValue: Math.max(0, Math.round(num(q.sellValue ?? q.outputValue))),
        petIncome: Math.max(0, num(q.petIncome ?? q.income ?? q.yieldRate, 1)),
        ...(q.yieldRate !== undefined
          ? { yieldRate: Math.max(0, num(q.yieldRate)) } : {}) }; }),
    upgrades: arr(o.upgrades, 8).map((v, i) => {
      const q = (v ?? {}) as Record<string, unknown>;
      return { ...declExtras(q, ["id", "name", "baseCost", "growth", "max"]),
        id: str(q.id, `up${i}`), name: str(q.name, "Upgrade"),
        baseCost: Math.max(1, Math.round(num(q.baseCost, 100))),
        growth: Math.max(1, num(q.growth, 1.6)),
        max: Math.min(50, Math.max(1, Math.round(num(q.max, 10)))) }; }),
    ...(reb ? { reset: {
      ...declExtras(reb, ["baseCost", "growth"]),
      baseCost: Math.max(1, Math.round(num(reb.baseCost, 50000))),
      growth: Math.max(1, num(reb.growth, 4)) } } : {}) };
}

/** scene.systems from generic input, filling missing systems from the
 *  legacy scene.farming/eggsteal aliases (generic wins). */
function normalizeSystems(rawSystems: unknown, rawFarming: unknown,
    rawEggsteal: unknown): SceneSystems | undefined {
  const sys = (rawSystems && typeof rawSystems === "object"
    ? rawSystems : {}) as Record<string, unknown>;
  const growGrid = normalizeGrowGrid(sys.growGrid ?? rawFarming);
  const carryQuest = normalizeCarryQuest(sys.carryQuest ?? rawEggsteal);
  if (!growGrid && !carryQuest) return undefined;
  return { ...(growGrid ? { growGrid } : {}),
    ...(carryQuest ? { carryQuest } : {}) };
}

const LEGACY_INTERACTION_SOURCES: Record<string, string> = {
  "farming.plots": "systems.growGrid.cells",
  "eggsteal.nests": "systems.carryQuest.sources",
  "eggsteal.guards": "systems.carryQuest.agents",
};
const LEGACY_INTERACTION_ACTIONS: Record<string, string> = {
  "farm.unlock": "system.grow.unlock", "farm.plant": "system.grow.plant",
  "farm.prepare": "system.grow.prepare", "farm.water": "system.grow.boost",
  "farm.harvest": "system.grow.harvest", "farm.growing": "system.grow.inspect",
  "farm.openShop": "system.grow.openStation",
  "farm.openMarket": "system.grow.openStation",
  "farm.openDecor": "system.grow.openStation",
};
const LEGACY_INTERACTION_KINDS: Record<string, string> = {
  plot: "cell", shop: "station", market: "station", barn: "building",
};
function normalizeInteractions(raw: unknown): Interactions | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const rule = (v: unknown): InteractionRule | null => {
    const q = (v ?? {}) as Record<string, unknown>;
    if (typeof q.action !== "string" || typeof q.label !== "string") return null;
    return { ...(typeof q.when === "string" ? { when: q.when.slice(0, 64) } : {}),
      action: (LEGACY_INTERACTION_ACTIONS[q.action] ?? q.action).slice(0, 64),
      label: q.label.slice(0, 96),
      ...(typeof q.icon === "string" ? { icon: q.icon.slice(0, 32) } : {}),
      ...(typeof q.glyph === "string" ? { glyph: q.glyph.slice(0, 4) } : {}),
      ...(typeof q.badge === "string" ? { badge: q.badge.slice(0, 24) } : {}) };
  };
  const list = (Array.isArray(o.interactables) ? o.interactables : [])
    .slice(0, 64).flatMap((v) => {
      const q = (v ?? {}) as Record<string, unknown>;
      if (typeof q.id !== "string" || typeof q.kind !== "string") return [];
      const pt = q.point && typeof q.point === "object"
        ? q.point as Record<string, unknown> : null;
      const states = Array.isArray(q.states)
        ? q.states.map(rule).filter((x): x is InteractionRule => !!x) : undefined;
      const base = rule(q);
      return [{ id: q.id.slice(0, 64),
        kind: (LEGACY_INTERACTION_KINDS[q.kind] ?? q.kind).slice(0, 32),
        radius: Math.min(50, Math.max(0.1, num(q.radius, 3))),
        ...(typeof q.priority === "number" ? { priority: q.priority } : {}),
        ...(pt ? { point: { x: num(pt.x), y: num(pt.y), z: num(pt.z) } } : {}),
        ...(typeof q.source === "string"
          ? { source: (LEGACY_INTERACTION_SOURCES[q.source] ?? q.source)
              .slice(0, 96) } : {}),
        ...(q.ownLandOnly === true ? { ownLandOnly: true } : {}),
        ...(typeof q.idField === "string" ? { idField: q.idField.slice(0, 32) } : {}),
        ...(states && states.length ? { states } : base ?? {}) }];
    });
  if (!list.length) return undefined;
  const f = (o.focus ?? {}) as Record<string, unknown>;
  return { version: 1, focus: { mode: "nearest",
    maxVertical: Math.min(100, Math.max(0, num(f.maxVertical, 4.5))) },
    interactables: list };
}
/** scene.runtime normalize/validate: the declarative program is
 *  preserved exactly (valid declarations round-trip untouched) with
 *  only caps + HTML/control-character sanitizing applied, mirroring
 *  the backend caps. Invalid declarations are kept so validate() can
 *  flag them instead of silently stripping a developer's program. */
const RUNTIME_OPS = new Set([
  "set", "add", "multiply", "clamp", "toggle", "if", "emit", "message",
  "sound", "vfx", "spawn", "despawn", "teleport", "damage", "heal",
  "give", "take", "buy", "sell", "questStart", "questAdvance",
  "questComplete", "dialogue", "vehicleEnter", "vehicleExit",
  "projectile", "applyForce", "setVelocity", "setComponent",
  "animation", "hud", "save", "win", "lose", "score", "wait",
]);
const RUNTIME_COMPONENTS = new Set([
  "render", "physics", "health", "ai", "combat", "inventory", "economy",
  "vehicle", "animation", "audio", "vfx", "network", "save",
]);
const RUNTIME_TOP_KEYS = new Set([
  "version", "enabled", "capabilities", "variables", "formulas",
  "player", "entities", "prefabs", "zones", "terrain", "inputActions",
  "hud", "quests", "dialogues", "economy", "events", "multiplayer",
  "save",
]);
const RUNTIME_PLAYER_KEYS = new Set([
  "health", "stamina", "inventory", "currencies", "tags",
]);
const RUNTIME_EXPR_KEYS = new Set([
  "when", "visiblewhen", "condition", "formula", "expr", "expression",
]);
const runtimeKeyNorm = (k: string) => k.toLowerCase().replace(/[_-]/g, "");
function sanitizeRuntimeValue(v: unknown, path: string[], depth: number,
    budget: { nodes: number }): unknown {
  if (--budget.nodes < 0) return undefined;
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v)
    ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  if (typeof v === "string") {
    const key = runtimeKeyNorm(path[path.length - 1] ?? "");
    // Expression strings (formulas, when/visibleWhen/condition) may
    // compare with < >; markup and control characters never survive.
    if (path[1] === "formulas" || RUNTIME_EXPR_KEYS.has(key)) {
      return v.replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/<\s*\/?\s*(script|style|iframe|img|svg|html|body|head|link|meta|object|embed|form|input|button|div|span)\b[^>]*>/gi, "")
        .slice(0, 512);
    }
    return v.replace(/[<>\u0000-\u001f\u007f]/g, "").slice(0, 1024);
  }
  if (depth <= 0) return undefined;
  if (Array.isArray(v)) {
    const isHeightSamples = path[1] === "terrain"
      && path.includes("heightfield")
      && ["heights", "data", "samples"].includes(path[path.length - 1] ?? "");
    const cap = isHeightSamples ? 65536
      : path.length === 2 && path[1] === "entities" ? 2000
      : path.length === 2 && path[1] === "capabilities" ? 64
      : path.length === 2 && (path[1] === "inputActions"
          || path[1] === "zones" || path[1] === "quests"
          || path[1] === "dialogues") ? 256
      : path.length === 3 && path[1] === "hud" && path[2] === "elements"
        ? 128
      : 4096;
    return v.slice(0, cap)
      .map((item, i) => sanitizeRuntimeValue(item,
        [...path, String(i)], depth - 1, budget))
      .filter((item) => item !== undefined);
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(v as Record<string, unknown>);
    const cap = path.length === 1 ? RUNTIME_TOP_KEYS.size + 16
      : path.length === 2 && (path[1] === "variables"
          || path[1] === "formulas" || path[1] === "prefabs") ? 256
      : path.length === 2 && path[1] === "events" ? 64
      : 64;
    for (const [key, val] of entries.slice(0, cap)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key)) continue;
      if (key === "__proto__" || key === "constructor"
        || key === "prototype") continue;
      const clean = sanitizeRuntimeValue(val, [...path, key],
        depth - 1, budget);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  return undefined;
}
function normalizeRuntime(raw: unknown): SceneRuntime | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const clean = sanitizeRuntimeValue(raw, ["runtime"], 16,
    { nodes: 100000 }) as Record<string, unknown>;
  const rt = clean as SceneRuntime;
  // Developer lobby size is clamped to the platform range like every
  // other Studio declaration; valid 1-50 values pass through exactly.
  if (rt.multiplayer && typeof rt.multiplayer === "object"
    && typeof rt.multiplayer.maxPlayers === "number") {
    rt.multiplayer = { ...rt.multiplayer,
      maxPlayers: Math.max(1, Math.min(50,
        Math.round(rt.multiplayer.maxPlayers))) };
  }
  if (rt.version === undefined) rt.version = 1;
  return rt;
}
/** Basic runtime errors for the Studio error list; the backend
 *  re-validates strictly (caps, protected scan) on deploy. */
function validateRuntime(rt: SceneRuntime | undefined): string[] {
  if (!rt) return [];
  const e: string[] = [];
  const rec = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === "object" && !Array.isArray(v)
      ? v as Record<string, unknown> : null;
  const idOk = (v: unknown) => typeof v === "string"
    && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v);
  if (rt.version !== 1) e.push("Runtime: version must be 1.");
  if (rt.enabled !== undefined && typeof rt.enabled !== "boolean")
    e.push("Runtime: enabled must be a boolean.");
  for (const key of Object.keys(rt)) {
    if (!RUNTIME_TOP_KEYS.has(key))
      e.push(`Runtime: "${key}" is not part of the runtime schema.`);
  }
  if (rt.capabilities !== undefined
    && (!Array.isArray(rt.capabilities)
      || rt.capabilities.some((c) => !idOk(c))))
    e.push("Runtime: capabilities must be id strings.");
  if (rt.formulas !== undefined) {
    const formulas = rec(rt.formulas);
    if (!formulas
      || Object.values(formulas).some((f) => typeof f !== "string" || !f))
      e.push("Runtime: formulas must map names to expression strings.");
  }
  if (rt.player !== undefined) {
    const player = rec(rt.player);
    if (!player) e.push("Runtime: player must be an object.");
    else for (const key of Object.keys(player)) {
      if (!RUNTIME_PLAYER_KEYS.has(key))
        e.push(`Runtime: player.${key} is protected — player may declare `
          + "health/stamina/inventory/currencies/tags only.");
    }
  }
  const checkIds = (list: unknown, label: string, max: number) => {
    if (list === undefined) return;
    if (!Array.isArray(list) || list.length > max) {
      e.push(`Runtime: ${label} must be an array of at most ${max}.`);
      return;
    }
    const seen = new Set<string>();
    list.forEach((item, i) => {
      const o = rec(item);
      if (!o || !idOk(o.id)) {
        e.push(`Runtime: ${label}[${i}] needs an id.`);
        return;
      }
      if (seen.has(o.id as string))
        e.push(`Runtime: ${label} id "${o.id as string}" is duplicated.`);
      seen.add(o.id as string);
    });
  };
  checkIds(rt.entities, "entities", 2000);
  if (Array.isArray(rt.entities)) {
    rt.entities.forEach((entity, i) => {
      const components = rec(rec(entity)?.components);
      if (rec(entity)?.components !== undefined && !components)
        e.push(`Runtime: entities[${i}].components must be an object.`);
      if (components) for (const name of Object.keys(components)) {
        if (!RUNTIME_COMPONENTS.has(name))
          e.push(`Runtime: entities[${i}].components.${name} is not a `
            + "runtime component.");
      }
    });
  }
  checkIds(rt.zones, "zones", 256);
  checkIds(rt.quests, "quests", 256);
  checkIds(rt.dialogues, "dialogues", 256);
  if (rt.inputActions !== undefined) {
    checkIds(rt.inputActions, "inputActions", 128);
    if (Array.isArray(rt.inputActions)) {
      rt.inputActions.forEach((action, i) => {
        if (!["context", "jump", "sit", "lie", "run", "joystick",
          "camera"].includes(action.control))
          e.push(`Runtime: inputActions[${i}].control must be context, `
            + "jump, sit, lie, run, joystick or camera.");
        if (action.trigger !== undefined
          && !["pressed", "released", "held", "axis"]
            .includes(action.trigger))
          e.push(`Runtime: inputActions[${i}].trigger must be pressed, `
            + "released, held or axis.");
        for (const key of Object.keys(action)) {
          if (!["id", "control", "trigger", "when", "do", "label", "icon"]
            .includes(key))
            e.push(`Runtime: inputActions[${i}].${key} is not part of `
              + "the input action schema.");
        }
      });
    }
  }
  if (rt.hud !== undefined) {
    const hud = rec(rt.hud);
    if (!hud) e.push("Runtime: hud must be an object.");
    else {
      checkIds(hud.elements, "hud.elements", 128);
      if (Array.isArray(hud.elements)) {
        (hud.elements as Array<Record<string, unknown>>)
          .forEach((el, i) => {
            if (!["text", "bar", "chip", "counter"]
              .includes(el.kind as string))
              e.push(`Runtime: hud.elements[${i}].kind must be text, bar, `
                + "chip or counter.");
          });
      }
    }
  }
  if (rt.events !== undefined) {
    if (Array.isArray(rt.events)) {
      checkIds(rt.events, "events", 256);
      rt.events.forEach((handler, i) => {
        if (!idOk(handler.on))
          e.push(`Runtime: events[${i}].on must be an event name like start.`);
        if (!Array.isArray(handler.do))
          e.push(`Runtime: events[${i}].do must be an instruction array.`);
      });
    } else {
      const events = rec(rt.events);
      if (!events) e.push("Runtime: events must be an object or handler list.");
      else for (const [name, handler] of Object.entries(events)) {
        if (!/^on[A-Z][A-Za-z0-9]{0,47}$/.test(name))
          e.push(`Runtime: events.${name} must be an event name like onStart.`);
        if (!Array.isArray(handler))
          e.push(`Runtime: events.${name} must be an instruction array.`);
      }
    }
  }
  if (rt.multiplayer !== undefined) {
    const mp = rec(rt.multiplayer);
    if (!mp) e.push("Runtime: multiplayer must be an object.");
    else {
      if (mp.maxPlayers !== undefined
        && (!Number.isInteger(mp.maxPlayers)
          || (mp.maxPlayers as number) < 1
          || (mp.maxPlayers as number) > 50))
        e.push("Runtime: multiplayer.maxPlayers must be an integer 1-50.");
      if (mp.tickRate !== undefined
        && (typeof mp.tickRate !== "number"
          || mp.tickRate < 1 || mp.tickRate > 120))
        e.push("Runtime: multiplayer.tickRate must be 1-120.");
    }
  }
  // Every {op, ...} object anywhere must be a known instruction and
  // must not drive the protected character.
  const walkOps = (v: unknown, depth: number) => {
    if (depth <= 0 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) { v.forEach((item) => walkOps(item, depth - 1)); return; }
    const o = v as Record<string, unknown>;
    if (o.op !== undefined) {
      if (typeof o.op !== "string" || !RUNTIME_OPS.has(o.op))
        e.push(`Runtime: unknown instruction op "${String(o.op)}".`);
      const target = typeof (o.target ?? o.entity ?? o.entityId) === "string"
        ? runtimeKeyNorm(String(o.target ?? o.entity ?? o.entityId)) : "";
      if (["player", "boy", "girl", "character", "avatar"].includes(target)
        && ["animation", "setVelocity"].includes(String(o.op)))
        e.push(`Runtime: ${String(o.op)} cannot target the protected `
          + "Boy/Girl character.");
      const path = typeof o.path === "string" ? o.path : "";
      if (/^(player|boy|girl|character)[._/-](speed|movement|jump|gravity|model|rig|animation|controller)/i
        .test(path))
        e.push(`Runtime: instruction path "${path}" is protected.`);
    }
    Object.values(o).forEach((item) => walkOps(item, depth - 1));
  };
  walkOps(rt, 16);
  return e;
}
/** Developer lobby size declared by the scene itself (runtime program
 *  first, then growGrid), so Studio's lobby field starts from the
 *  developer's declaration instead of overwriting it on deploy. */
function sceneLobbySize(s: Scene): number | null {
  const fromRuntime = s.runtime?.multiplayer?.maxPlayers;
  if (typeof fromRuntime === "number" && Number.isInteger(fromRuntime))
    return Math.max(1, Math.min(50, fromRuntime));
  const fromGrow = s.systems?.growGrid?.multiplayer?.maxPlayers;
  if (typeof fromGrow === "number" && Number.isInteger(fromGrow))
    return Math.max(1, Math.min(50, fromGrow));
  return null;
}
function normalize(raw: unknown): Scene | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.format !== "3d" || !Array.isArray(o.platforms)) return null;
  if (typeof o.version === "number" && o.version > 4) return null;
  const pt = (v: unknown): Point => {
    const p = (v ?? {}) as Record<string, unknown>;
    return { x: num(p.x), y: num(p.y), z: num(p.z) };
  };
  const plat = (v: unknown): Platform => {
    const p = (v ?? {}) as Record<string, unknown>;
    return { x: num(p.x), y: num(p.y), z: num(p.z), w: Math.max(0.1, num(p.w, 4)),
      d: Math.max(0.1, num(p.d, 4)), h: Math.max(0.1, num(p.h, 1)),
      color: typeof p.color === "string" ? p.color : undefined,
      texture: typeof p.texture === "string" ? p.texture : undefined };
  };
  const seenIds = new Set<string>();
  const obj = (v: unknown): SceneObject => {
    const p = (v ?? {}) as Record<string, unknown>;
    // Legacy object types alias to generic cell/station/building;
    // buy/sell role is inferred from shop/market when undeclared.
    const legacyType = typeof p.type === "string"
      ? { plot: "cell", shop: "station", market: "station",
          barn: "building" }[p.type] : undefined;
    const type = oneOf(legacyType ?? p.type, OBJECT_TYPES, "box");
    const declStr = (k: string) => typeof p[k] === "string" && p[k]
      ? (p[k] as string).replace(/[<>\u0000-\u001f\u007f]/g, "").slice(0, 96)
      : undefined;
    const d = OBJECT_DEFAULTS[type];
    const a = (p.animation ?? {}) as Record<string, unknown>;
    const l = (p.logic ?? {}) as Record<string, unknown>;
    let id = typeof p.id === "string" && p.id ? p.id : uid();
    if (seenIds.has(id)) id = uid();
    seenIds.add(id);
    const cy = (p.cycle ?? null) as Record<string, unknown> | null;
    return { id, type, x: num(p.x), y: num(p.y), z: num(p.z),
      sx: Math.max(0.05, num(p.sx, d.sx)), sy: Math.max(0.05, num(p.sy, d.sy)),
      sz: Math.max(0.05, num(p.sz, d.sz)), rotY: num(p.rotY),
      color: hex(p.color, d.color),
      ...(typeof p.color2 === "string" ? { color2: hex(p.color2, d.color) } : {}),
      texture: oneOf(p.texture, TEXTURES, d.texture),
      solid: typeof p.solid === "boolean" ? p.solid : d.solid,
      ...(cy && typeof cy === "object" ? { cycle: {
        period: num(cy.period, 4), on: num(cy.on, 2),
        ...(typeof cy.phase === "number" ? { phase: cy.phase } : {}) } } : {}),
      ...(p.crumble === true ? { crumble: true } : {}),
      ...(p.climb === true || type === "ladder" ? { climb: true } : {}),
      ...(declStr("sign") ? { sign: declStr("sign") } : {}),
      ...(declStr("paint") ? { paint: declStr("paint") } : {}),
      ...(declStr("accent") ? { accent: declStr("accent") } : {}),
      ...(Array.isArray(p.goods) ? { goods: p.goods
          .filter((g): g is string => typeof g === "string")
          .slice(0, 64).map((g) => g.slice(0, 64)) } : {}),
      ...(declStr("role") ? { role: declStr("role") }
        : p.type === "shop" ? { role: "primary" }
        : p.type === "market" ? { role: "sell" } : {}),
      ...(declStr("visual") ? { visual: declStr("visual") } : {}),
      ...(typeof p.parcel === "number" ? { parcel: p.parcel } : {}),
      ...(declStr("localId") ? { localId: declStr("localId") } : {}),
      ...(declStr("stationId") ? { stationId: declStr("stationId") } : {}),
      ...(declStr("stationRole")
        ? { stationRole: declStr("stationRole") } : {}),
      ...(p.profile !== undefined
        ? { profile: sanitizeDeclarative(p.profile) } : {}),
      animation: { kind: oneOf(a.kind, ANIM_KINDS, d.animation.kind),
        axis: oneOf(a.axis, ["x", "y", "z"] as const, d.animation.axis),
        distance: num(a.distance, d.animation.distance), speed: num(a.speed, d.animation.speed),
        ...(typeof a.phase === "number" ? { phase: a.phase } : {}),
        ...(typeof a.amplitude === "number" ? { amplitude: a.amplitude } : {}) },
      logic: { onTouch: oneOf(l.onTouch, ON_TOUCH, d.logic.onTouch),
        amount: num(l.amount, d.logic.amount),
        message: typeof l.message === "string" ? l.message : d.logic.message,
        target: typeof l.target === "string" ? l.target : d.logic.target } };
  };
  const trig = (v: unknown): Trigger => {
    const p = (v ?? {}) as Record<string, unknown>;
    return { x: num(p.x), y: num(p.y), z: num(p.z), r: Math.max(0.1, num(p.r, 3)),
      action: oneOf(p.action, ON_TOUCH, "message"), // same vocabulary as logic.onTouch
      message: typeof p.message === "string" ? p.message : "" };
  };
  const objects = Array.isArray(o.objects) ? o.objects.map(obj) : [];
  const finish = o.finish && typeof o.finish === "object" ? plat(o.finish) : null;
  const skyRaw = (o.sky ?? {}) as Record<string, unknown>;
  const rulesRaw = (o.rules ?? {}) as Record<string, unknown>;
  const hasCollectible = objects.some((x) => x.logic.onTouch === "collect");
  return { format: "3d", version: 4, spawn: pt(o.spawn), platforms: o.platforms.map(plat),
    checkpoints: Array.isArray(o.checkpoints) ? o.checkpoints.map(pt) : [],
    finish, voidY: num(o.voidY, -20),
    sky: { color: hex(skyRaw.color, "#87ceeb"),
      fog: Math.max(0, Math.min(1000, num(skyRaw.fog, 90))) },
    objects,
    triggers: Array.isArray(o.triggers) ? o.triggers.map(trig) : [],
    rules: { // Runtime scenes declare their own win condition
        // (rounds/waves/laps/open-ended/...); preserve it exactly.
        winCondition: o.runtime && typeof rulesRaw.winCondition === "string"
          && /^[a-z][a-z0-9_-]{0,31}$/.test(rulesRaw.winCondition)
          ? rulesRaw.winCondition as WinCondition
          : oneOf(rulesRaw.winCondition,
            ["finish", "collect_all", "reach_score"] as const,
            finish ? "finish" : hasCollectible ? "collect_all" : "finish"),
      lives: Math.max(1, Math.round(num(rulesRaw.lives, 3))),
      timerSec: Math.max(0, num(rulesRaw.timerSec, 0)),
      scoreTarget: Math.max(0, num(rulesRaw.scoreTarget, 100)),
      ...(typeof rulesRaw.fallRespawn === "string"
        ? { fallRespawn: rulesRaw.fallRespawn.slice(0, 64) } : {}) },
    systems: normalizeSystems(o.systems, o.farming, o.eggsteal),
    interactions: normalizeInteractions(o.interactions),
    runtime: normalizeRuntime(o.runtime),
    ...(Array.isArray(o.stages) ? { stages: o.stages } : {}),
    ...(o.bounds && typeof o.bounds === "object" ? { bounds: o.bounds } : {}),
    ...(typeof o.name === "string" ? { name: o.name } : {}) };
}
const rawVersion = (raw: unknown): number | null =>
  raw && typeof raw === "object" && typeof (raw as Record<string, unknown>).version === "number"
    ? (raw as Record<string, unknown>).version as number : null;

function validate(s: Scene): string[] {
  const e: string[] = [];
  if (s.platforms.length < 1) e.push("At least 1 platform is required.");
  if (s.platforms.length > 5000) e.push("Maximum 5000 platforms.");
  if (s.checkpoints.length > 200) e.push("Maximum 200 checkpoints.");
  if (s.objects.length > 2000) e.push("Maximum 2000 objects.");
  s.platforms.forEach((p, i) => {
    if (!(p.w > 0 && p.d > 0 && p.h > 0)) e.push(`Platform ${i + 1}: size must be > 0.`);
    if ([p.x, p.y, p.z].some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6))
      e.push(`Platform ${i + 1}: position out of bounds.`);
  });
  const ids = new Set<string>();
  s.objects.forEach((o, i) => {
    if (ids.has(o.id)) e.push(`Object ${i + 1}: duplicate id.`);
    ids.add(o.id);
    if (!(o.sx > 0 && o.sy > 0 && o.sz > 0)) e.push(`${o.type} ${i + 1}: size must be > 0.`);
    if ([o.x, o.y, o.z].some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6))
      e.push(`${o.type} ${i + 1}: position out of bounds.`);
  });
  s.objects.forEach((o, i) => {
    if (o.logic.onTouch === "teleport") {
      if (!o.logic.target) e.push(`${o.type} ${i + 1}: teleport needs a target object id.`);
      else if (!ids.has(o.logic.target)) e.push(`${o.type} ${i + 1}: teleport target "${o.logic.target}" is not an object in this scene.`);
      else if (o.logic.target === o.id) e.push(`${o.type} ${i + 1}: teleport target cannot be itself.`);
    }
  });
  s.triggers.forEach((t, i) => { if (!(t.r > 0)) e.push(`Trigger ${i + 1}: radius must be > 0.`); });
  const growGrid = s.systems?.growGrid?.enabled ? s.systems.growGrid : null;
  const carryQuestRaw = s.systems?.carryQuest as
    { enabled?: boolean } | undefined;
  const carryQuest = carryQuestRaw?.enabled ? carryQuestRaw : null;
  if (growGrid) {
    if (!growGrid.currencyName.trim() || growGrid.currencyName.length > 32)
      e.push("GrowGrid: currency name must be 1-32 characters.");
    if (!Number.isInteger(growGrid.startingCoins) || growGrid.startingCoins < 0 || growGrid.startingCoins > 100000)
      e.push("GrowGrid: starting coins must be an integer 0-100000.");
    if (growGrid.cells.length < 1) e.push("GrowGrid: at least 1 cell is required.");
    if (growGrid.cells.length > 1000) e.push("GrowGrid: maximum 1000 cells.");
    const cellIds = new Set<string>();
    growGrid.cells.forEach((cell, i) => {
      if (!cell.id || cellIds.has(cell.id)) e.push(`GrowGrid cell ${i + 1}: id missing or duplicate.`);
      cellIds.add(cell.id);
      if ([cell.x, cell.y, cell.z].some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6))
        e.push(`GrowGrid cell ${cell.id}: position out of bounds.`);
    });
    const stationList = Array.isArray(growGrid.stations)
      ? growGrid.stations : Object.values(growGrid.stations);
    if (stationList.length < 1) e.push("GrowGrid: at least 1 station is required.");
    if (stationList.length > 16) e.push("GrowGrid: maximum 16 stations.");
    stationList.forEach((st) => {
      if (!st || [st.x, st.y, st.z].some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6))
        e.push("GrowGrid: station position is required.");
    });
    if (growGrid.itemKinds.length < 1) e.push("GrowGrid: at least 1 item kind is required.");
    if (growGrid.itemKinds.length > 50) e.push("GrowGrid: maximum 50 item kinds.");
    const kindIds = new Set<string>();
    growGrid.itemKinds.forEach((c) => {
      if (!c.id || kindIds.has(c.id)) e.push(`GrowGrid item kind "${c.name}": id missing or duplicate.`);
      kindIds.add(c.id);
      if (!Number.isInteger(c.seedPrice) || c.seedPrice < 0) e.push(`GrowGrid item kind ${c.name}: seed price must be an integer >= 0.`);
      if (!Number.isInteger(c.sellPrice) || c.sellPrice < 0) e.push(`GrowGrid item kind ${c.name}: sell price must be an integer >= 0.`);
      if (!(c.growthSec >= 1 && c.growthSec <= 604800)) e.push(`GrowGrid item kind ${c.name}: growth time must be 1-604800 sec.`);
      if (!Number.isInteger(c.yield) || c.yield < 1 || c.yield > 100) e.push(`GrowGrid item kind ${c.name}: yield must be an integer 1-100.`);
      if (!Number.isInteger(c.unlockLevel) || c.unlockLevel < 1 || c.unlockLevel > 99) e.push(`GrowGrid item kind ${c.name}: unlock level must be an integer 1-99.`);
      if (!/^#[0-9a-f]{6}$/i.test(c.color)) e.push(`GrowGrid item kind ${c.name}: color must be #rrggbb.`);
    });
  }
  e.push(...validateRuntime(s.runtime));
  // Enabled-system/runtime scenes are open-ended: the declared program
  // decides win/lose, so no finish gate or collectible is required.
  const runtimeEnabled = s.runtime?.enabled !== false && !!s.runtime;
  if (!growGrid && !carryQuest && !runtimeEnabled && s.rules.winCondition === "finish" && (!s.finish || !(s.finish.w > 0)))
    e.push("Finish gate is required when win condition is Finish.");
  const collectibles = s.objects.filter((o) => o.logic.onTouch === "collect").length;
  if (!growGrid && !carryQuest && !runtimeEnabled && s.rules.winCondition === "collect_all" && collectibles < 1)
    e.push("Collect All needs at least 1 collectible object (coin/star or logic = collect).");
  if (!growGrid && !carryQuest && !runtimeEnabled && s.rules.winCondition === "reach_score") {
    if (!(s.rules.scoreTarget > 0)) e.push("Reach Score needs a score target > 0.");
    if (collectibles < 1) e.push("Reach Score needs at least 1 collectible object to earn score.");
  }
  if (!(s.rules.lives >= 1)) e.push("Lives must be at least 1.");
  if (s.rules.timerSec < 0) e.push("Timer cannot be negative.");
  if (!s.spawn) e.push("Spawn point is required.");
  return e;
}
function nextVersion(v?: string | null): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? "");
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : "1.0.0";
}

/* -------------------------------------------------------- audit panel */
/** Archive submit cap, enforced on the client before base64 encoding.
 *  The server must re-validate size + magic bytes; this is UX only. */
const AUDIT_ARCHIVE_CAP = 10 * 1024 * 1024; // 10 MB
const AUDIT_ARCHIVE_RE = /\.(zip|tar\.gz)$/i;
const auditArchiveError = (f: File): string => {
  if (!AUDIT_ARCHIVE_RE.test(f.name))
    return `"${f.name}" is not a .zip or .tar.gz archive — only those two formats can be submitted.`;
  if (f.size === 0) return `"${f.name}" is empty — nothing to audit.`;
  if (f.size > AUDIT_ARCHIVE_CAP)
    return `"${f.name}" is ${(f.size / 1048576).toFixed(1)} MB, over the 10 MB archive cap — not submitted. ` +
      "Trim the archive or submit a GitHub URL instead.";
  return "";
};
/** Magic-byte check so a renamed file is caught before upload:
 *  zip = PK\x03\x04 (or empty-archive PK\x05\x06), gzip = \x1f\x8b. */
function auditArchiveMagicOk(name: string, buf: Uint8Array): boolean {
  if (/\.zip$/i.test(name))
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b &&
      ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06));
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}
const fileBytesToBase64 = (buf: Uint8Array): string => {
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000)
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
};

/** Honest status wording: never claim an audit ran/passed unless the
 *  server status actually says so. queued_disabled = recorded, but the
 *  auditor is not configured yet, so nothing has been audited. A
 *  "completed" audit is not called a pass unless the verdict says PASS. */
function auditStatusText(status?: string | null, message?: string | null): string {
  const s = (status ?? "").trim().toLowerCase();
  const extra = message?.trim() ? ` ${message.trim()}` : "";
  switch (s) {
    case "queued_disabled":
      return `Queued — the auditor is not configured yet, so this submission has not been audited yet.${extra}`;
    case "queued": case "pending":
      return `Queued — waiting to be dispatched to the auditor.${extra}`;
    case "dispatched":
      return `Dispatched to the auditor — waiting for it to run and report back.${extra}`;
    case "dispatch_failed":
      return `Dispatch to the auditor failed — this submission was not audited.${extra}`;
    case "running": case "in_progress": case "processing":
      return `Audit running…${extra}`;
    case "completed": case "complete": case "done": case "finished":
      return `Audit completed — see the report below.${extra}`;
    case "passed": case "pass":
      return `Audit passed.${extra}`;
    case "failed": case "error":
      return `Audit failed.${extra}`;
    case "":
      return message?.trim() ?? "Submitted — refresh the reports list for its status.";
    default:
      return `Status: ${status}.${extra}`;
  }
}
const auditReportSource = (r: ApiAuditReport) =>
  r.sourceName ?? r.archiveName ?? r.archive_name ??
  r.sourceUrl ?? r.source_url ?? "";
const auditReportMarkdown = (r: ApiAuditReport) =>
  r.markdown ?? r.reportMarkdown ?? r.report_markdown ?? "";
const auditReportDate = (r: ApiAuditReport) => r.createdAt ?? r.created_at ?? "";
const auditTools = (r: ApiAuditReport): ApiAuditTool[] =>
  Array.isArray(r.tools) ? r.tools : [];
const auditFindings = (r: ApiAuditReport): Array<ApiAuditFinding | string> =>
  Array.isArray(r.findings) ? r.findings : [];
const AUDIT_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
const auditSeverity = (f: ApiAuditFinding | string): string => {
  const s = typeof f === "string" ? "" : (f.severity ?? "").trim().toLowerCase();
  return (AUDIT_SEVERITIES as readonly string[]).includes(s) ? s : "unknown";
};
/** Severity counts: the report's own counts when sent, else counted from
 *  the findings list. Never invented — absent data stays absent. */
function auditSeverityCounts(r: ApiAuditReport):
    { counts: Record<string, number>; total: number } | null {
  const explicit = r.severityCounts ?? r.severity_counts;
  if (explicit && typeof explicit === "object") {
    const counts: Record<string, number> = {};
    let total = 0;
    for (const [k, v] of Object.entries(explicit)) {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) continue;
      const key = (AUDIT_SEVERITIES as readonly string[]).includes(k.toLowerCase())
        ? k.toLowerCase() : "unknown";
      counts[key] = (counts[key] ?? 0) + v; total += v;
    }
    if (total > 0 || auditFindings(r).length === 0) return { counts, total };
  }
  const findings = auditFindings(r);
  if (!findings.length) return null;
  const counts: Record<string, number> = {};
  for (const f of findings) {
    const s = auditSeverity(f); counts[s] = (counts[s] ?? 0) + 1;
  }
  return { counts, total: findings.length };
}
function auditFindingParts(f: ApiAuditFinding | string) {
  if (typeof f === "string")
    return { severity: "unknown", title: f, where: "", meta: "", body: "" };
  const file = f.file_path ?? f.file ?? f.path ?? "";
  const line = typeof f.start_line === "number" ? f.start_line
    : typeof f.line === "number" ? f.line : null;
  return {
    severity: auditSeverity(f),
    title: f.title ?? f.message ?? f.rule_id ?? f.rule ?? "Finding",
    where: file ? `${file}${line !== null && line > 0 ? `:${line}` : ""}` : "",
    meta: [f.tool, f.rule_id ?? f.rule, f.category,
      f.fingerprint ? `fingerprint ${f.fingerprint}` : ""]
      .filter(Boolean).join(" · "),
    body: f.detail ?? f.description ??
      (f.title && f.message && f.message !== f.title ? f.message : ""),
  };
}
/* Progress stages derived ONLY from the job status + reported tools.
 * The backend has no live per-stage feed: queued/dispatched/running come
 * from the job row, tool detail arrives with the auditor callback, so a
 * stage is shown current/done only when the status proves it. */
type AuditStageState = "done" | "current" | "pending" | "failed" | "disabled";
interface AuditStage { label: string; state: AuditStageState; detail: string }
function auditStages(r: ApiAuditReport): AuditStage[] {
  const s = (r.status ?? "").trim().toLowerCase();
  const tools = auditTools(r);
  const toolsDone = tools.filter((t) =>
    ["completed", "skipped", "failed"].includes((t.status ?? "").toLowerCase())).length;
  const toolDetail = tools.length
    ? `${toolsDone}/${tools.length} tool step(s) reported`
    : "Tool detail arrives with the auditor's report";
  const st = (label: string, state: AuditStageState, detail = ""): AuditStage =>
    ({ label, state, detail });
  switch (s) {
    case "queued_disabled":
      return [st("Submitted", "done"),
        st("Queued", "disabled", "Auditor not configured yet — recorded only, not audited"),
        st("Auditor running", "pending"), st("Report", "pending")];
    case "queued": case "pending": case "":
      return [st("Submitted", "done"), st("Queued", "current", "Waiting for dispatch"),
        st("Auditor running", "pending"), st("Report", "pending")];
    case "dispatched":
      return [st("Submitted", "done"), st("Queued", "done"),
        st("Auditor running", "current", "Dispatched — waiting for the auditor to report back"),
        st("Report", "pending")];
    case "dispatch_failed":
      return [st("Submitted", "done"), st("Queued", "done"),
        st("Auditor running", "failed", r.error ?? "Dispatch failed — not audited"),
        st("Report", "pending")];
    case "running": case "in_progress": case "processing":
      return [st("Submitted", "done"), st("Queued", "done"),
        st("Auditor running", "current", toolDetail), st("Report", "pending")];
    case "completed": case "complete": case "done": case "finished":
    case "passed": case "pass":
      return [st("Submitted", "done"), st("Queued", "done"),
        st("Auditor running", "done", toolDetail),
        st("Report", "done", r.verdict ? `Verdict: ${r.verdict}` : "Report received")];
    case "failed": case "error":
      return [st("Submitted", "done"), st("Queued", "done"),
        st("Auditor running", "failed", r.error ?? toolDetail),
        st("Report", tools.length || auditReportMarkdown(r) ? "done" : "pending",
          "See findings/report below if returned")];
    default:
      return [st("Submitted", "done"),
        st("Queued", "current", `Server status: ${r.status}`),
        st("Auditor running", "pending"), st("Report", "pending")];
  }
}
const AUDIT_ACTIVE_STATUSES = ["queued", "pending", "dispatched", "running",
  "in_progress", "processing"];

/* ------------------------------------------------------------ viewport */
interface Cam { yaw: number; pitch: number; zoom: number; cx: number; cy: number; tx: number; tz: number }
function project(cam: Cam, w: number, h: number, x: number, y: number, z: number) {
  const dx = x - cam.tx, dz = z - cam.tz;
  const c = Math.cos(cam.yaw), sn = Math.sin(cam.yaw);
  const rx = dx * c - dz * sn, rz = dx * sn + dz * c;
  const scale = cam.zoom;
  return { sx: w / 2 + cam.cx + rx * scale,
    sy: h / 2 + cam.cy + (rz * Math.sin(cam.pitch) - y * Math.cos(cam.pitch)) * scale,
    depth: rz };
}
function shade(hexColor: string, f: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hexColor ?? "");
  if (!m) return hexColor || "#7c3aed";
  const n = parseInt(m[1], 16);
  const r = Math.min(255, ((n >> 16) & 255) * f), g = Math.min(255, ((n >> 8) & 255) * f),
    b = Math.min(255, (n & 255) * f);
  return `rgb(${r|0},${g|0},${b|0})`;
}
type Pt2 = { sx: number; sy: number };

function Studio() {
  const [user, setUser] = useState<ApiUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [games, setGames] = useState<ApiGame[]>([]);
  const [gameId, setGameId] = useState("");
  const [scene, setScene] = useState<Scene>(template);
  const [sel, setSel] = useState<Sel>(null);
  const [snap, setSnap] = useState(true);
  const [version, setVersion] = useState("1.0.0");
  const [lobbySize, setLobbySize] = useState(20);
  const [notice, setNotice] = useState(""); const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const C_TEMPLATES: Record<string,string> = {
    Starter: '#include "gv.h"\n\nvoid gv_on_start(void) {\n  gv_message("Welcome!");\n}\n\nvoid gv_on_collect(int id) {\n  gv_add_score(10);\n}\n',
    Quest: '#include "gv.h"\nint collected = 0;\nvoid gv_on_collect(int id) {\n  collected = collected + 1;\n  gv_add_score(25);\n  if (collected >= 5) { gv_win(); }\n}\n',
    Timer: '#include "gv.h"\nvoid gv_on_update(float dt) {\n  if (gv_time() > 60.0) { gv_lose(); }\n}\n',
  };
  const [code, setCode] = useState(() =>
    localStorage.getItem("gv_studio_code") || C_TEMPLATES.Starter);
  const [langMode, setLangMode] = useState<"c"|"cpp"|"visual">(
    () => (localStorage.getItem("gv_studio_lang") as "c"|"cpp"|"visual") || "cpp");
  const CPP_TEMPLATES: Record<string,string> = {
    Starter: '#include "gv/sdk.hpp"\nusing namespace gv::sdk;\n\nextern "C" void gv_on_start() {\n  message("Welcome!");\n}\nextern "C" void gv_on_collect(int id) { add_score(10); }\n',
    Quest: '#include "gv/sdk.hpp"\nusing namespace gv::sdk;\nint collected = 0;\nextern "C" void gv_on_collect(int id) {\n  collected += 1; add_score(25);\n  if (collected >= 5) { win(); }\n}\n',
  };
  const VISUAL_DEFAULT = JSON.stringify({ nodes: [
    { id: "e1", type: "on_collect" }, { id: "a1", type: "add_score", value: 10 },
    { id: "b1", type: "branch_score_ge", value: 50 }, { id: "w1", type: "win" },
    { id: "m1", type: "message", text: "Keep going" }],
    edges: [{ from: "e1", to: "a1" }, { from: "a1", to: "b1" },
      { from: "b1", to: "w1", port: "true" }, { from: "b1", to: "m1", port: "false" }] }, null, 2);
  const [visualGraph, setVisualGraph] = useState(() =>
    localStorage.getItem("gv_studio_visual") || VISUAL_DEFAULT);
  const [visualJson, setVisualJson] = useState(false);
  // Single sync point: canvas, JSON editor and palette all write the
  // graph text + localStorage together. Compile/deploy read visualGraph
  // exactly as before.
  const setVisual = (text: string) => {
    setVisualGraph(text); localStorage.setItem("gv_studio_visual", text);
  };
  const addVisualNode = (type: string) => {
    const g = parseVisualGraph(visualGraph);
    if (!g) { setCompileOut("Visual graph JSON is invalid — fix it before adding nodes."); return; }
    let id = "n" + (g.nodes.length + 1) + "_" + type;
    let suffix = 1;
    while (g.nodes.some((n) => n.id === id)) id = `n${g.nodes.length + 1}_${type}_${++suffix}`;
    const idx = g.nodes.length;
    g.nodes.push(makeVisualNode(type, id,
      30 + (idx % 4) * 200, 30 + Math.floor(idx / 4) * 110));
    // Auto-connect from the previous node only when that edge is valid:
    // never into an event, never a second "next" edge, and branch nodes
    // need an explicit true/false choice on the canvas.
    const prev = g.nodes[g.nodes.length - 2];
    if (prev && !VISUAL_EVENTS.includes(type) && prev.type !== "branch_score_ge"
        && !g.edges.some((e) => e.from === prev.id && (e.port ?? "next") === "next"))
      g.edges.push({ from: prev.id, to: id });
    setVisual(JSON.stringify(g, null, 2));
  };
  const [compileOut, setCompileOut] = useState("");
  const [assetOut, setAssetOut] = useState("");
  const [assets, setAssets] = useState<ApiAsset[] | null>(null);
  const [assetNote, setAssetNote] = useState("");
  const [assetBusy, setAssetBusy] = useState(false);
  // Source-code auditor panel (selected game only).
  const [auditUrl, setAuditUrl] = useState("");
  const [auditFile, setAuditFile] = useState<File | null>(null);
  const auditFileRef = useRef<HTMLInputElement>(null);
  // null = unknown yet; false = auditor not configured (honest disabled
  // banner; submissions are recorded queued_disabled, never audited).
  const [auditEnabled, setAuditEnabled] = useState<boolean | null>(null);
  const [auditStatus, setAuditStatus] = useState("");
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditReports, setAuditReports] = useState<ApiAuditReport[] | null>(null);
  const [auditNote, setAuditNote] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditSelectedId, setAuditSelectedId] = useState("");
  // Publish gate: audit must be bound to a deployed version to count.
  const [auditVersions, setAuditVersions] = useState<ApiVersion[]>([]);
  const [auditVersionId, setAuditVersionId] = useState("");
  const [publishReviews, setPublishReviews] = useState<ApiPublishReview[]>([]);
  const auditGameRef = useRef("");
  // Assumed asset endpoint takes base64 JSON, so uploads are capped
  // small on the client; bigger files are reported, never silently sent.
  const ASSET_UPLOAD_CAP = 2_000_000;
  const loadAssets = useCallback(async (gameIdToLoad: string) => {
    if (!gameIdToLoad) { setAssets(null); return; }
    try {
      const r = await api.listAssets(gameIdToLoad);
      setAssets(r.assets ?? r.items ?? []); setAssetNote("");
    } catch (e) {
      const st = (e as ApiError)?.status;
      setAssets([]);
      setAssetNote(st === 404 || st === 503
        ? "Asset storage isn't live on the server yet, so there are no uploaded assets to list."
        : `Could not list assets: ${(e as Error).message}`);
    }
  }, []);
  const importAssets = async (files: File[]) => {
    if (!game || !files.length) return;
    setAssetBusy(true);
    const lines: string[] = [];
    try {
      // 1) Server-side validation first (type/size rules), exactly as
      // before. A mixed batch answers ok:false, which api.call throws —
      // the per-file results ride along in ApiError.payload.
      let results: { name: string; ok: boolean; kind?: string; error?: string }[] = [];
      try {
        results = (await api.validateAssets(game.id,
          files.map((f) => ({ name: f.name, size: f.size })))).results;
      } catch (e) {
        const payload = (e as ApiError)?.payload as
          { results?: typeof results } | undefined;
        if (!payload?.results) throw e;
        results = payload.results;
      }
      // 2) Upload each valid, small-enough file as base64 JSON.
      for (const f of files) {
        const v = results.find((r) => r.name === f.name);
        if (!v?.ok) { lines.push(`✗ ${f.name}: ${v?.error ?? "validation failed"}`); continue; }
        if (f.size > ASSET_UPLOAD_CAP) {
          lines.push(`✗ ${f.name}: valid ${v.kind ?? "asset"}, but ${(f.size / 1e6).toFixed(1)} MB is over the ${(ASSET_UPLOAD_CAP / 1e6).toFixed(0)} MB upload cap — not uploaded.`);
          continue;
        }
        try {
          const buf = new Uint8Array(await f.arrayBuffer());
          let bin = "";
          for (let i = 0; i < buf.length; i += 0x8000)
            bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          await api.uploadAsset(game.id, { name: f.name,
            contentType: f.type || undefined, dataBase64: btoa(bin) });
          lines.push(`✓ ${f.name} (${v.kind}) uploaded`);
        } catch (e) {
          const st = (e as ApiError)?.status;
          lines.push(st === 404 || st === 503
            ? `✗ ${f.name}: validated as ${v.kind}, but the asset upload endpoint isn't live on the server yet — not uploaded.`
            : `✗ ${f.name}: upload failed — ${(e as Error).message}`);
        }
      }
    } catch (err) { lines.push((err as Error).message); }
    setAssetOut(lines.join("\n"));
    setAssetBusy(false);
    loadAssets(game.id);
  };
  const highlightC = (src: string) => src
    .replace(/&/g,"&amp;").replace(/</g,"&lt;")
    .replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)/g,'<span style="color:#6b7280">$1</span>')
    .replace(/("(?:[^"\\]|\\.)*")/g,'<span style="color:#fbbf24">$1</span>')
    .replace(/\b(int|float|double|void|char|const|constexpr|bool|auto|namespace|using|extern|if|else|while|for|return|break|continue|true|false)\b/g,'<span style="color:#c084fc">$1</span>')
    .replace(/\b(gv_[a-z_]+|gv::sdk::[a-z_]+|message|add_score|win|lose)\b/g,'<span style="color:#22d3ee">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g,'<span style="color:#f472b6">$1</span>');
  const compileCode = async () => {
    if (!game) { setCompileOut("Select a game first."); return; }
    try { const graph = langMode === "visual" ? JSON.parse(visualGraph) : undefined;
      const r = await api.compileC(game.id, code, langMode, graph);
      setCompileOut(r.ok ? `✓ Compiled OK — ${r.stats.functions} function(s), ${r.stats.instructions} instructions. Security scan passed.`
        : [...r.errors.map(e=>`Line ${e.line}: ${e.message}`),
           ...r.flags.map(f=>`Line ${f.line}: [${f.severity}] ${f.detail}`)].join("\n"));
    } catch (e) { setCompileOut((e as Error).message); }
  };
  const undoRef = useRef<Scene[]>([]); const redoRef = useRef<Scene[]>([]);
  const lastEditRef = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const [, force] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef<Cam>({ yaw: 0.6, pitch: 0.9, zoom: 14, cx: 0, cy: 60, tx: 0, tz: 10 });
  const polysRef = useRef<Array<{ sel: Sel; pts: Pt2[] }>>([]);
  const dragRef = useRef<{ mode: string; x: number; y: number; moved: boolean;
    start: Scene; hit: Sel } | null>(null);
  const playerRef = useRef({ x: 0, y: 12, z: -2, vy: 0, keys: {} as Record<string, boolean> });

  const game = games.find((g) => g.id === gameId);
  const errors = useMemo(() => validate(scene), [scene]);

  const loadAuditReports = useCallback(async (gameIdToLoad: string) => {
    if (!gameIdToLoad) { setAuditReports(null); return; }
    setAuditLoading(true);
    api.myVersions(gameIdToLoad).then((r) => {
      if (auditGameRef.current !== gameIdToLoad) return;
      setAuditVersions(r.versions);
      setAuditVersionId((prev) => prev && r.versions.some((v) => v.id === prev)
        ? prev : (r.versions.find((v) => v.status === "in_review")?.id ?? ""));
    }).catch(() => {});
    api.publishReviews(gameIdToLoad).then((r) => {
      if (auditGameRef.current === gameIdToLoad) setPublishReviews(r.reviews);
    }).catch(() => {});
    try {
      const r = await api.auditReports(gameIdToLoad);
      if (auditGameRef.current !== gameIdToLoad) return; // game switched
      if (typeof r.enabled === "boolean") setAuditEnabled(r.enabled);
      setAuditReports(r.reports ?? r.items ?? []);
      setAuditNote(r.unavailable
        ? "Audit storage isn't available on the server yet (migration pending), so there are no reports to list."
        : "");
    } catch (e) {
      if (auditGameRef.current !== gameIdToLoad) return;
      const st = (e as ApiError)?.status;
      setAuditReports([]);
      setAuditNote(st === 404 || st === 503
        ? "The audit reports endpoint isn't live on the server yet, so there are no reports to list."
        : `Could not load audit reports: ${(e as Error).message}`);
    } finally {
      if (auditGameRef.current === gameIdToLoad) setAuditLoading(false);
    }
  }, []);
  /** Shared submit-result handling for URL + archive submissions. */
  const applyAuditSubmit = (r: Awaited<ReturnType<typeof api.submitAudit>>) => {
    if (typeof r.enabled === "boolean") setAuditEnabled(r.enabled);
    const status = r.job?.status ?? r.status ?? r.report?.status ?? r.audit?.status;
    setAuditStatus(auditStatusText(status, r.message));
    const reportId = r.job?.id ?? r.report?.id ?? r.audit?.id ?? r.id;
    if (reportId) setAuditSelectedId(reportId);
  };
  const auditSubmitError = (e: unknown, kind: string) => {
    // queued_disabled may arrive as an error body — surface it honestly
    // instead of calling the submission a failure or a success.
    const payload = (e as ApiError)?.payload as
      { status?: string; message?: string; enabled?: boolean } | undefined;
    if (typeof payload?.enabled === "boolean") setAuditEnabled(payload.enabled);
    const st = (e as ApiError)?.status;
    setAuditStatus(payload?.status
      ? auditStatusText(payload.status, payload.message)
      : st === 404 || st === 503
        ? `The audit submit endpoint isn't live on the server yet — the ${kind} was not submitted.`
        : `${kind} submit failed — nothing was queued. ${(e as Error).message}`);
  };
  const submitAudit = async () => {
    if (!game || auditBusy) return;
    const sourceUrl = auditUrl.trim();
    let parsed: URL;
    try { parsed = new URL(sourceUrl); } catch {
      setAuditStatus("Enter a valid GitHub repository or archive URL first."); return;
    }
    if (parsed.protocol !== "https:" ||
        !["github.com", "codeload.github.com", "raw.githubusercontent.com"]
          .includes(parsed.hostname)) {
      setAuditStatus("Source must be an https:// GitHub repository or archive URL " +
        "(github.com / codeload.github.com / raw.githubusercontent.com)."); return;
    }
    setAuditBusy(true); setAuditStatus("Submitting for audit…");
    try { applyAuditSubmit(await api.submitAudit(game.id, sourceUrl)); }
    catch (e) { auditSubmitError(e, "URL"); }
    finally { setAuditBusy(false); }
    loadAuditReports(game.id);
  };
  const pickAuditFile = (f: File | null) => {
    setAuditFile(f);
    if (f) {
      const err = auditArchiveError(f);
      setAuditStatus(err ||
        `Archive ready: ${f.name} (${(f.size / 1048576).toFixed(2)} MB). ` +
        "It will be sent base64-encoded (10 MB cap) when you submit.");
    }
  };
  const submitAuditArchive = async () => {
    if (!game || auditBusy || !auditFile) return;
    const err = auditArchiveError(auditFile);
    if (err) { setAuditStatus(err); return; }
    setAuditBusy(true);
    setAuditStatus(`Reading ${auditFile.name}…`);
    try {
      const buf = new Uint8Array(await auditFile.arrayBuffer());
      if (!auditArchiveMagicOk(auditFile.name, buf)) {
        setAuditStatus(`"${auditFile.name}" does not look like a real ` +
          `${/\.zip$/i.test(auditFile.name) ? "zip" : "gzip (.tar.gz)"} file ` +
          "(magic bytes mismatch) — not submitted.");
        return;
      }
      setAuditStatus(`Uploading ${auditFile.name} for audit…`);
      applyAuditSubmit(await api.submitAuditArchive(game.id, {
        name: auditFile.name, size: auditFile.size,
        contentType: auditFile.type || undefined,
        dataBase64: fileBytesToBase64(buf) }, auditVersionId || undefined));
      setAuditFile(null);
      if (auditFileRef.current) auditFileRef.current.value = "";
    } catch (e) { auditSubmitError(e, "Archive"); }
    finally { setAuditBusy(false); }
    loadAuditReports(game.id);
  };
  /** Selecting a report also fetches its detail (list items omit the
   *  markdown); a failed detail fetch keeps the list data as-is. */
  const selectAuditReport = (r: ApiAuditReport) => {
    if (r.id === auditSelectedId) { setAuditSelectedId(""); return; }
    setAuditSelectedId(r.id);
    if (!game || auditReportMarkdown(r)) return;
    const gameIdAtSelect = game.id;
    api.auditReport(gameIdAtSelect, r.id).then((d) => {
      if (auditGameRef.current !== gameIdAtSelect) return;
      const detail = d.report ?? d.job;
      if (!detail) return;
      if (typeof d.enabled === "boolean") setAuditEnabled(d.enabled);
      setAuditReports((prev) => (prev ?? []).map((x) =>
        x.id === r.id ? { ...x, ...detail, id: x.id } : x));
    }).catch(() => { /* list data already shown; detail is best-effort */ });
  };
  const auditSelected = (auditReports ?? []).find((r) => r.id === auditSelectedId) ?? null;
  // Poll while any job is genuinely in flight (not queued_disabled: that
  // cannot move until the auditor is configured). Stops on terminal.
  const auditHasActive = (auditReports ?? []).some((r) =>
    AUDIT_ACTIVE_STATUSES.includes((r.status ?? "").trim().toLowerCase()));
  useEffect(() => {
    if (!gameId || !auditHasActive) return;
    const t = setInterval(() => loadAuditReports(gameId), 15000);
    return () => clearInterval(t);
  }, [gameId, auditHasActive, loadAuditReports]);

  const commit = useCallback((next: Scene) => {
    undoRef.current.push(clone(scene)); if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = []; lastEditRef.current = { key: "", at: 0 };
    setScene(next); force((n) => n + 1);
  }, [scene]);
  /** Inspector edits: coalesce rapid changes to the same field into one undo step. */
  const editScene = useCallback((next: Scene, key: string) => {
    const now = Date.now();
    if (lastEditRef.current.key !== key || now - lastEditRef.current.at > 900) {
      undoRef.current.push(clone(scene)); if (undoRef.current.length > 60) undoRef.current.shift();
      redoRef.current = []; force((n) => n + 1);
    }
    lastEditRef.current = { key, at: now };
    setScene(next);
  }, [scene]);
  const undo = useCallback(() => { const p = undoRef.current.pop(); if (!p) return;
    redoRef.current.push(clone(scene)); lastEditRef.current = { key: "", at: 0 };
    setScene(p); force((n) => n + 1); }, [scene]);
  const redo = useCallback(() => { const p = redoRef.current.pop(); if (!p) return;
    undoRef.current.push(clone(scene)); lastEditRef.current = { key: "", at: 0 };
    setScene(p); force((n) => n + 1); }, [scene]);

  useEffect(() => {
    if (!getToken()) { setAuthChecked(true); return; }
    api.me().then((r) => setUser(r.user)).catch(() => {}).finally(() => setAuthChecked(true));
  }, []);
  const loadGames = useCallback(async () => {
    const r = await api.myGames(); setGames(r.games);
    if (r.games.length && !gameId) setGameId(r.games[0].id);
  }, [gameId]);
  useEffect(() => { if (user?.developerEnabled) loadGames().catch((e) => setError((e as Error).message)); }, [user, loadGames]);
  useEffect(() => { if (gameId) loadAssets(gameId); }, [gameId, loadAssets]);
  useEffect(() => {
    auditGameRef.current = gameId;
    setAuditStatus(""); setAuditReports(null); setAuditNote("");
    setAuditSelectedId(""); setAuditLoading(false);
    setAuditFile(null); setAuditEnabled(null);
    if (auditFileRef.current) auditFileRef.current.value = "";
    if (gameId) loadAuditReports(gameId);
  }, [gameId, loadAuditReports]);

  // Load scene: local autosave first, else published scene, else template.
  // v3 scenes are migrated to v4 in memory (objects/triggers/rules/sky defaults).
  useEffect(() => {
    if (!gameId) return;
    const g = games.find((x) => x.id === gameId);
    setVersion(nextVersion(g?.current_version));
    setLobbySize(Math.max(1, Math.min(50, g?.max_players ?? 20)));
    undoRef.current = []; redoRef.current = [];
    const saved = localStorage.getItem(`gv_studio_${gameId}`);
    if (saved) {
      try {
        const raw: unknown = JSON.parse(saved);
        const s = normalize(raw);
        if (s) { setScene(s); setSel(null);
          const declared = sceneLobbySize(s);
          if (declared !== null) setLobbySize(declared);
          if (rawVersion(raw) !== 4) setNotice("Migrated saved v3 scene to v4 in memory — deploy sends version 4.");
          return; }
      } catch { /* fall through to published scene */ }
    }
    fetch(`${API}/api/games/${gameId}/scene`).then(async (r) => {
      if (!r.ok) throw new Error("none");
      const d = await r.json() as { scene?: unknown };
      const raw = d.scene ?? d;
      const s = normalize(raw);
      setScene(s ?? template()); setSel(null);
      const declared = s ? sceneLobbySize(s) : null;
      if (declared !== null) setLobbySize(declared);
      setNotice(s ? (rawVersion(raw) === 4 ? "Loaded published v4 scene."
          : "Loaded published v3 scene, migrated to v4 in memory — deploy sends version 4.")
        : "No published 3D scene — started from template.");
    }).catch(() => { setScene(template()); setSel(null); setNotice("New scene from template."); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId]);
  useEffect(() => {
    if (gameId) localStorage.setItem(`gv_studio_${gameId}`, JSON.stringify(serialize(scene)));
  }, [scene, gameId]);

  /* drawing */
  useEffect(() => {
    const cv = canvasRef.current; if (!cv) return;
    let raf = 0; let last = performance.now();
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const parent = cv.parentElement; if (!parent) return;
      const w = parent.clientWidth, h = parent.clientHeight;
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      const ctx = cv.getContext("2d"); if (!ctx) return;
      const cam = camRef.current;
      const P = (x: number, y: number, z: number) => project(cam, w, h, x, y, z);
      // sky + fog
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, shade(scene.sky.color, 1.05));
      grad.addColorStop(1, shade(scene.sky.color, 0.45));
      ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h);
      // grid
      ctx.strokeStyle = "rgba(139,92,246,.25)"; ctx.lineWidth = 1;
      for (let i = -20; i <= 20; i += 5) {
        let a = P(cam.tx + i, 0, cam.tz - 25), b = P(cam.tx + i, 0, cam.tz + 25);
        ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
        a = P(cam.tx - 25, 0, cam.tz + i); b = P(cam.tx + 25, 0, cam.tz + i);
        ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
      }
      const poly = (pts: Pt2[], fill: string, stroke?: string, lw = 2) => {
        ctx.beginPath(); pts.forEach((q, i) => i ? ctx.lineTo(q.sx, q.sy) : ctx.moveTo(q.sx, q.sy));
        ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
      };
      const line = (a: Pt2, b: Pt2, color: string, lw = 1) => {
        ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy);
        ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.stroke();
      };
      const ellipsePts = (cx: number, cy: number, rx: number, ry: number): Pt2[] =>
        Array.from({ length: 20 }, (_, i) => { const t = (i / 20) * Math.PI * 2;
          return { sx: cx + Math.cos(t) * rx, sy: cy + Math.sin(t) * ry }; });
      const pattern = (pts: Pt2[], texture: Texture) => {
        if (texture === "none") return;
        ctx.save();
        ctx.beginPath(); pts.forEach((q, i) => i ? ctx.lineTo(q.sx, q.sy) : ctx.moveTo(q.sx, q.sy));
        ctx.closePath(); ctx.clip();
        const xs = pts.map((p) => p.sx), ys = pts.map((p) => p.sy);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const step = Math.max(7, cam.zoom * 0.55);
        if (texture === "checker") {
          ctx.fillStyle = "rgba(15,23,42,.55)";
          for (let x = x0, i = 0; x < x1; x += step, i++)
            for (let y = y0, j = 0; y < y1; y += step, j++)
              if ((i + j) % 2 === 0) ctx.fillRect(x, y, step, step);
        } else if (texture === "brick" || texture === "wood") {
          ctx.strokeStyle = texture === "brick" ? "rgba(69,10,10,.6)" : "rgba(69,26,3,.55)";
          ctx.lineWidth = 1.4;
          for (let y = y0 + step / 2; y < y1; y += step / 2) line({ sx: x0, sy: y }, { sx: x1, sy: y }, ctx.strokeStyle as string, 1.4);
          if (texture === "brick")
            for (let x = x0 + step / 2; x < x1; x += step) line({ sx: x, sy: y0 }, { sx: x, sy: y1 }, "rgba(69,10,10,.45)", 1.2);
        } else if (texture === "metal") {
          for (let x = x0 - (y1 - y0); x < x1; x += step)
            line({ sx: x, sy: y1 }, { sx: x + (y1 - y0), sy: y0 }, "rgba(255,255,255,.35)", 1.6);
        } else if (texture === "water" || texture === "lava") {
          ctx.strokeStyle = texture === "water" ? "rgba(224,242,254,.8)" : "rgba(254,215,170,.9)";
          ctx.lineWidth = 1.8;
          for (let y = y0 + step / 2; y < y1; y += step) {
            ctx.beginPath();
            for (let x = x0; x <= x1; x += 4) {
              const yy = y + Math.sin((x - x0) / 7) * 2.5;
              x === x0 ? ctx.moveTo(x, yy) : ctx.lineTo(x, yy);
            }
            ctx.stroke();
          }
        } else { // grass / stone speckle
          ctx.fillStyle = texture === "grass" ? "rgba(20,83,45,.65)" : "rgba(41,37,36,.55)";
          for (let x = x0 + 3; x < x1; x += step / 1.6)
            for (let y = y0 + 3; y < y1; y += step / 1.6) {
              ctx.beginPath(); ctx.arc(x + ((x * 7 + y * 13) % 5), y, 1.8, 0, 7); ctx.fill();
            }
        }
        ctx.restore();
      };
      const isSel = (s: Sel) => !!sel && !!s && sel.kind === s.kind && sel.index === s.index;
      /** Cuboid centred at (cx,cy,cz); returns top-face points for hit-testing. */
      const cuboid = (cx: number, cy: number, cz: number, sx: number, sy: number, sz: number,
          rotYDeg: number, col: string, texture: Texture, selected: boolean): Pt2[] => {
        const r = (rotYDeg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
        const corner = (lx: number, y: number, lz: number) =>
          P(cx + lx * c - lz * sn, y, cz + lx * sn + lz * c);
        const hx = sx / 2, hz = sz / 2, top = cy + sy / 2, bot = cy - sy / 2;
        const T = [corner(-hx, top, -hz), corner(hx, top, -hz), corner(hx, top, hz), corner(-hx, top, hz)];
        const B = [corner(-hx, bot, -hz), corner(hx, bot, -hz), corner(hx, bot, hz), corner(-hx, bot, hz)];
        poly([T[3], T[2], B[2], B[3]], shade(col, 0.55));
        poly([T[1], T[2], B[2], B[1]], shade(col, 0.75));
        poly(T, shade(col, 1.15), selected ? "#22D3EE" : undefined);
        pattern(T, texture);
        if (selected) { // outline footprint too, so flat objects stay visible
          ctx.beginPath(); B.forEach((q, i) => i ? ctx.lineTo(q.sx, q.sy) : ctx.moveTo(q.sx, q.sy));
          ctx.closePath(); ctx.strokeStyle = "#22D3EE"; ctx.lineWidth = 1.5; ctx.stroke();
        }
        return T;
      };
      const label = (x: number, y: number, z: number, text: string, color = "#fff") => {
        const q = P(x, y, z);
        ctx.fillStyle = color; ctx.font = "bold 11px sans-serif"; ctx.textAlign = "center";
        ctx.fillText(text, q.sx, q.sy);
      };

      type Renderable = { depth: number; draw: () => void };
      const items: Renderable[] = [];
      const addPlatform = (p: Platform, s: Sel, finish = false) => items.push({
        depth: P(p.x, 0, p.z).depth,
        draw: () => {
          const top = cuboid(p.x, p.y + p.h / 2, p.z, p.w, p.h, p.d, 0,
            p.color || (finish ? "#f59e0b" : "#7c3aed"), "none", isSel(s));
          polysRef.current.push({ sel: s, pts: top });
          if (finish) label(p.x, p.y + p.h + 2, p.z, "FINISH", "#fbbf24");
        } });
      scene.platforms.forEach((p, i) => addPlatform(p, { kind: "platform", index: i }));
      if (scene.finish) addPlatform(scene.finish, { kind: "finish", index: 0 }, true);

      scene.triggers.forEach((t, i) => items.push({
        depth: P(t.x, 0, t.z).depth - 0.01,
        draw: () => {
          const c = P(t.x, t.y, t.z);
          const pts = ellipsePts(c.sx, c.sy, Math.max(8, t.r * cam.zoom),
            Math.max(5, t.r * cam.zoom * Math.sin(cam.pitch)));
          ctx.save(); ctx.setLineDash([6, 5]);
          poly(pts, isSel({ kind: "trigger", index: i }) ? "rgba(34,211,238,.28)" : "rgba(34,211,238,.13)",
            isSel({ kind: "trigger", index: i }) ? "#22D3EE" : "rgba(34,211,238,.7)", 1.8);
          ctx.restore();
          polysRef.current.push({ sel: { kind: "trigger", index: i }, pts });
          label(t.x, t.y + 0.8, t.z, `⚡ ${t.action}`, "#a5f3fc");
        } }));

      const tSec = now / 1000;
      scene.objects.forEach((o, i) => {
        // Visual-only animation preview (scene data is not mutated).
        let { x, y, z, rotY } = o;
        const a = o.animation;
        if (a.kind === "spin") rotY += tSec * a.speed; // speed = deg/sec
        else if (a.kind === "bob") y += Math.sin(tSec * a.speed * 2) * Math.abs(a.distance || 0.5);
        else if (a.kind === "bounce") y += Math.abs(Math.sin(tSec * a.speed * 2)) * Math.abs(a.distance || 1);
        else if (a.kind === "move") {
          const off = Math.sin(tSec * a.speed) * a.distance / 2;
          if (a.axis === "x") x += off; else if (a.axis === "y") y += off; else z += off;
        }
        items.push({ depth: P(x, 0, z).depth, draw: () => {
          const s: Sel = { kind: "object", index: i };
          const selected = isSel(s);
          const c = P(x, y, z);
          const rx = Math.max(7, (o.sx / 2) * cam.zoom), ry = Math.max(7, (o.sy / 2) * cam.zoom);
          let hit: Pt2[];
          switch (o.type) {
            case "sphere": {
              hit = ellipsePts(c.sx, c.sy, rx, ry);
              poly(hit, shade(o.color, 1), selected ? "#22D3EE" : undefined);
              pattern(hit, o.texture);
              ctx.fillStyle = "rgba(255,255,255,.55)";
              ctx.beginPath(); ctx.arc(c.sx - rx * 0.35, c.sy - ry * 0.35, Math.max(2.5, rx * 0.22), 0, 7); ctx.fill();
              break; }
            case "cylinder": {
              const topC = P(x, y + o.sy / 2, z), botC = P(x, y - o.sy / 2, z);
              const eRx = Math.max(7, (o.sx / 2) * cam.zoom), eRy = eRx * 0.42;
              poly([{ sx: topC.sx - eRx, sy: topC.sy }, { sx: topC.sx + eRx, sy: topC.sy },
                { sx: botC.sx + eRx, sy: botC.sy }, { sx: botC.sx - eRx, sy: botC.sy }], shade(o.color, 0.75));
              hit = ellipsePts(topC.sx, topC.sy, eRx, eRy);
              poly(hit, shade(o.color, 1.15), selected ? "#22D3EE" : undefined);
              pattern(hit, o.texture);
              break; }
            case "cone": {
              const apex = P(x, y + o.sy / 2, z), base = P(x, y - o.sy / 2, z);
              hit = [apex, { sx: base.sx + rx, sy: base.sy }, { sx: base.sx - rx, sy: base.sy }];
              poly(hit, shade(o.color, 0.95), selected ? "#22D3EE" : undefined);
              poly(ellipsePts(base.sx, base.sy, rx, rx * 0.35), shade(o.color, 0.6));
              break; }
            case "tree": {
              const trunk = P(x, y - o.sy / 2, z);
              ctx.fillStyle = "#78350f";
              ctx.fillRect(trunk.sx - 3, c.sy, 6, Math.max(6, trunk.sy - c.sy));
              hit = ellipsePts(c.sx, c.sy - ry * 0.25, rx * 1.15, ry * 0.85);
              poly(hit, shade(o.color, 0.9), selected ? "#22D3EE" : undefined);
              poly(ellipsePts(c.sx, c.sy - ry * 0.75, rx * 0.75, ry * 0.6), shade(o.color, 1.15));
              pattern(hit, o.texture);
              break; }
            case "house": {
              hit = cuboid(x, y - o.sy * 0.12, z, o.sx, o.sy * 0.76, o.sz, rotY, o.color, o.texture, selected);
              const ridgeL = P(x - o.sx / 2, y + o.sy / 2, z), ridgeR = P(x + o.sx / 2, y + o.sy / 2, z);
              const eaveL = P(x - o.sx / 2, y + o.sy * 0.26, z + o.sz / 2);
              const eaveR = P(x + o.sx / 2, y + o.sy * 0.26, z + o.sz / 2);
              poly([ridgeL, ridgeR, eaveR, eaveL], "#7f1d1d", selected ? "#22D3EE" : undefined);
              break; }
            case "rock": {
              hit = [[-1, 0.5], [-0.6, -0.4], [0, -1], [0.7, -0.5], [1, 0.4], [0.4, 0.9], [-0.5, 0.9]]
                .map(([lx, ly]) => ({ sx: c.sx + lx * rx, sy: c.sy + ly * ry * 0.8 }));
              poly(hit, shade(o.color, 0.95), selected ? "#22D3EE" : undefined);
              pattern(hit, o.texture);
              break; }
            case "coin": {
              const wob = Math.abs(Math.cos(tSec * (o.animation.kind === "spin" ? o.animation.speed : 60) * Math.PI / 180));
              hit = ellipsePts(c.sx, c.sy, Math.max(3, rx * (0.25 + 0.75 * wob)), ry);
              poly(hit, shade(o.color, 1.1), selected ? "#22D3EE" : "#b45309");
              ctx.fillStyle = "#92400e"; ctx.font = `bold ${Math.max(9, ry)}px sans-serif`;
              ctx.textAlign = "center"; ctx.fillText("$", c.sx, c.sy + ry * 0.38);
              break; }
            case "star": {
              hit = Array.from({ length: 10 }, (_, k) => {
                const ang = -Math.PI / 2 + (k * Math.PI) / 5 + (rotY * Math.PI) / 180;
                const rad = k % 2 === 0 ? Math.max(rx, ry) : Math.max(rx, ry) * 0.45;
                return { sx: c.sx + Math.cos(ang) * rad, sy: c.sy + Math.sin(ang) * rad };
              });
              poly(hit, shade(o.color, 1.1), selected ? "#22D3EE" : "#b45309");
              break; }
            case "npc": case "enemy": {
              const bodyY = c.sy + ry * 0.25;
              hit = ellipsePts(c.sx, c.sy, rx * 0.85, ry);
              poly(ellipsePts(c.sx, bodyY, rx * 0.8, ry * 0.72), shade(o.color, 0.95),
                selected ? "#22D3EE" : undefined);
              ctx.fillStyle = o.type === "npc" ? "#fcd9b8" : shade(o.color, 1.25);
              ctx.beginPath(); ctx.arc(c.sx, c.sy - ry * 0.62, Math.max(5, rx * 0.52), 0, 7); ctx.fill();
              if (selected) { ctx.strokeStyle = "#22D3EE"; ctx.lineWidth = 2; ctx.stroke(); }
              ctx.fillStyle = "#111827";
              const eye = Math.max(1.6, rx * 0.09), ex = rx * 0.2, ey = c.sy - ry * 0.66;
              ctx.beginPath(); ctx.arc(c.sx - ex, ey, eye, 0, 7); ctx.arc(c.sx + ex, ey, eye, 0, 7); ctx.fill();
              if (o.type === "enemy") { // horns
                poly([{ sx: c.sx - rx * 0.55, sy: c.sy - ry * 0.95 },
                  { sx: c.sx - rx * 0.3, sy: c.sy - ry * 0.8 },
                  { sx: c.sx - rx * 0.62, sy: c.sy - ry * 0.68 }], "#7f1d1d");
                poly([{ sx: c.sx + rx * 0.55, sy: c.sy - ry * 0.95 },
                  { sx: c.sx + rx * 0.3, sy: c.sy - ry * 0.8 },
                  { sx: c.sx + rx * 0.62, sy: c.sy - ry * 0.68 }], "#7f1d1d");
              }
              break; }
            case "door": case "sign": {
              const topC = P(x, y + o.sy / 2, z), botC = P(x, y - o.sy / 2, z);
              hit = [{ sx: topC.sx - rx, sy: topC.sy }, { sx: topC.sx + rx, sy: topC.sy },
                { sx: botC.sx + rx, sy: botC.sy }, { sx: botC.sx - rx, sy: botC.sy }];
              if (o.type === "sign") {
                ctx.fillStyle = "#78350f";
                ctx.fillRect(c.sx - 2.5, c.sy, 5, Math.max(6, botC.sy - c.sy));
                const board = [{ sx: c.sx - rx, sy: c.sy - ry }, { sx: c.sx + rx, sy: c.sy - ry },
                  { sx: c.sx + rx, sy: c.sy + ry * 0.25 }, { sx: c.sx - rx, sy: c.sy + ry * 0.25 }];
                poly(board, shade(o.color, 1.05), selected ? "#22D3EE" : "#451a03");
                pattern(board, o.texture);
                ctx.fillStyle = "#fff7ed"; ctx.font = `bold ${Math.max(10, ry * 0.8)}px sans-serif`;
                ctx.textAlign = "center"; ctx.fillText("!", c.sx, c.sy);
              } else {
                poly(hit, shade(o.color, 1), selected ? "#22D3EE" : "#451a03", 3);
                pattern(hit, o.texture);
                ctx.fillStyle = "#fbbf24";
                ctx.beginPath(); ctx.arc(c.sx + rx * 0.55, c.sy, 3.5, 0, 7); ctx.fill();
              }
              break; }
            case "cell": {
              hit = cuboid(x, y, z, o.sx, o.sy, o.sz, rotY, o.color, o.texture, selected);
              label(x, y + o.sy / 2 + 0.7, z, "🌱", "#bbf7d0");
              break; }
            case "station": case "building": {
              hit = cuboid(x, y - o.sy * 0.12, z, o.sx, o.sy * 0.76, o.sz, rotY, o.color, o.texture, selected);
              const ridgeL = P(x - o.sx / 2, y + o.sy / 2, z), ridgeR = P(x + o.sx / 2, y + o.sy / 2, z);
              const eaveL = P(x - o.sx / 2, y + o.sy * 0.26, z + o.sz / 2);
              const eaveR = P(x + o.sx / 2, y + o.sy * 0.26, z + o.sz / 2);
              poly([ridgeL, ridgeR, eaveR, eaveL],
                o.type === "building" ? "#450a0a" : o.role === "sell" ? "#14532d" : "#92400e",
                selected ? "#22D3EE" : undefined);
              label(x, y + o.sy / 2 + 1, z, `${ICONS[o.type]} ${(o.sign ?? o.type).toUpperCase()}`, "#fff");
              break; }
            default: // box
              hit = cuboid(x, y, z, o.sx, o.sy, o.sz, rotY, o.color, o.texture, selected);
          }
          polysRef.current.push({ sel: s, pts: hit });
          if (selected) label(x, y + o.sy / 2 + 1.1, z, `${ICONS[o.type]} ${o.type}`, "#a5f3fc");
        } });
      });

      polysRef.current = [];
      items.sort((a, b) => a.depth - b.depth).forEach((it) => it.draw());
      // fog wash over the world
      if (scene.sky.fog > 0) { // fog = visibility distance; shorter = denser wash
        const alpha = Math.max(0.04, Math.min(0.4, (1 - Math.min(scene.sky.fog, 220) / 220) * 0.4));
        ctx.fillStyle = `rgba(226,232,240,${alpha.toFixed(3)})`;
        ctx.fillRect(0, 0, w, h);
      }
      const marker = (pt: Point, color: string, text: string, s?: Sel) => {
        const q = P(pt.x, pt.y, pt.z);
        ctx.fillStyle = color; ctx.beginPath(); ctx.arc(q.sx, q.sy, 7, 0, 7); ctx.fill();
        if (s && isSel(s)) { ctx.strokeStyle = "#22D3EE"; ctx.lineWidth = 2.5; ctx.stroke(); }
        ctx.fillStyle = "#fff"; ctx.font = "11px sans-serif"; ctx.textAlign = "center";
        ctx.fillText(text, q.sx, q.sy - 12);
        if (s) polysRef.current.push({ sel: s, pts: ellipsePts(q.sx, q.sy, 11, 11) });
      };
      marker(scene.spawn, "#22c55e", "SPAWN", { kind: "spawn", index: 0 });
      scene.checkpoints.forEach((cp, i) =>
        marker(cp, "#22D3EE", `CP${i + 1}`, { kind: "checkpoint", index: i }));
      if (preview) {
        const pl = playerRef.current, k = pl.keys, sp = 8 * dt;
        if (k.w) pl.z += sp; if (k.s) pl.z -= sp; if (k.a) pl.x -= sp; if (k.d) pl.x += sp;
        pl.vy -= 22 * dt; pl.y += pl.vy * dt;
        let ground = scene.voidY;
        for (const p of scene.platforms)
          if (Math.abs(pl.x - p.x) <= p.w / 2 && Math.abs(pl.z - p.z) <= p.d / 2)
            ground = Math.max(ground, p.y + p.h);
        for (const o of scene.objects)
          if (o.solid && Math.abs(pl.x - o.x) <= o.sx / 2 && Math.abs(pl.z - o.z) <= o.sz / 2)
            ground = Math.max(ground, o.y + o.sy / 2);
        if (pl.y <= ground + 0.9) { pl.y = ground + 0.9; pl.vy = 0;
          if (k[" "]) pl.vy = 8.6; }
        if (pl.y < scene.voidY + 1) { pl.x = scene.spawn.x; pl.y = scene.spawn.y + 1; pl.z = scene.spawn.z; pl.vy = 0; }
        cam.tx = pl.x; cam.tz = pl.z;
        marker(pl, "#f472b6", "YOU (WASD+Space)");
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [scene, sel, preview]);

  /* editing helpers */
  const selectedPlatform = sel?.kind === "platform" ? scene.platforms[sel.index]
    : sel?.kind === "finish" ? scene.finish : null;
  const selectedObject = sel?.kind === "object" ? scene.objects[sel.index] : undefined;
  const selectedTrigger = sel?.kind === "trigger" ? scene.triggers[sel.index] : undefined;
  const editPlatform = (patch: Partial<Platform>) => {
    if (!sel) return; const next = clone(scene);
    if (sel.kind === "platform" && next.platforms[sel.index]) Object.assign(next.platforms[sel.index], patch);
    else if (sel.kind === "finish" && next.finish) Object.assign(next.finish, patch);
    else return;
    editScene(next, `platform-${sel.kind}-${sel.index}-${Object.keys(patch)[0]}`);
  };
  const editPoint = (patch: Partial<Point>) => {
    if (!sel) return; const next = clone(scene);
    if (sel.kind === "spawn") Object.assign(next.spawn, patch);
    else if (sel.kind === "checkpoint" && next.checkpoints[sel.index])
      Object.assign(next.checkpoints[sel.index], patch);
    else return;
    editScene(next, `point-${sel.kind}-${sel.index}-${Object.keys(patch)[0]}`);
  };
  const editObject = (patch: ObjOver) => {
    if (sel?.kind !== "object" || !scene.objects[sel.index]) return;
    const next = clone(scene); const o = next.objects[sel.index];
    const { animation, logic: lg, ...rest } = patch;
    Object.assign(o, rest);
    if (animation) Object.assign(o.animation, animation);
    if (lg) Object.assign(o.logic, lg);
    editScene(next, `object-${sel.index}-${Object.keys(patch)[0]}`);
  };
  const editTrigger = (patch: Partial<Trigger>) => {
    if (sel?.kind !== "trigger" || !scene.triggers[sel.index]) return;
    const next = clone(scene); Object.assign(next.triggers[sel.index], patch);
    editScene(next, `trigger-${sel.index}-${Object.keys(patch)[0]}`);
  };
  const groundTopAt = (x: number, z: number): number => {
    let top = 10;
    for (const p of scene.platforms)
      if (Math.abs(x - p.x) <= p.w / 2 && Math.abs(z - p.z) <= p.d / 2)
        top = Math.max(top, p.y + p.h);
    return top;
  };
  const addPlatform = () => { const next = clone(scene);
    const last = next.platforms[next.platforms.length - 1];
    next.platforms.push({ x: last ? last.x : 0, y: last ? last.y + 0.5 : 9,
      z: last ? last.z + 8 : 8, w: 5, d: 5, h: 1.2, color: "#8B5CF6" });
    commit(next); setSel({ kind: "platform", index: next.platforms.length - 1 }); };
  const addCheckpoint = () => { const next = clone(scene);
    next.checkpoints.push({ x: 0, y: 12, z: next.checkpoints.length * 10 + 10 });
    commit(next); setSel({ kind: "checkpoint", index: next.checkpoints.length - 1 }); };
  const addObject = (type: ObjType) => {
    if (scene.objects.length >= 2000) { setError("Maximum 2000 objects."); return; }
    const cam = camRef.current;
    const offset = (scene.objects.length % 5) - 2;
    const x = Math.round(cam.tx) + offset, z = Math.round(cam.tz);
    const hover = type === "coin" || type === "star" ? 0.8 : 0;
    const o = onGround(type, x, groundTopAt(x, z), z, {}, hover);
    const next = clone(scene); next.objects.push(o);
    commit(next); setSel({ kind: "object", index: next.objects.length - 1 });
    setNotice(`Added ${type} — drag it in the viewport or edit it in Properties.`);
  };
  const addTrigger = () => { const cam = camRef.current; const next = clone(scene);
    next.triggers.push({ x: Math.round(cam.tx), y: groundTopAt(cam.tx, cam.tz) + 1,
      z: Math.round(cam.tz), r: 3, action: "message", message: "Hello!" });
    commit(next); setSel({ kind: "trigger", index: next.triggers.length - 1 }); };
  const addFinish = () => { const cam = camRef.current; const next = clone(scene);
    next.finish = { x: Math.round(cam.tx), y: groundTopAt(cam.tx, cam.tz),
      z: Math.round(cam.tz), w: 4, d: 4, h: 3, color: "#f59e0b" };
    commit(next); setSel({ kind: "finish", index: 0 }); };
  const duplicate = useCallback(() => {
    if (!sel) return; const next = clone(scene);
    if (sel.kind === "platform" && next.platforms[sel.index]) {
      const p = { ...next.platforms[sel.index] }; p.z += p.d + 2; next.platforms.push(p);
      commit(next); setSel({ kind: "platform", index: next.platforms.length - 1 });
    } else if (sel.kind === "object" && next.objects[sel.index]) {
      const o = JSON.parse(JSON.stringify(next.objects[sel.index])) as SceneObject;
      o.id = uid(); o.x += 2; o.z += 2; next.objects.push(o);
      commit(next); setSel({ kind: "object", index: next.objects.length - 1 });
    } else if (sel.kind === "trigger" && next.triggers[sel.index]) {
      const t = { ...next.triggers[sel.index] }; t.x += 3; next.triggers.push(t);
      commit(next); setSel({ kind: "trigger", index: next.triggers.length - 1 });
    } else if (sel.kind === "checkpoint" && next.checkpoints[sel.index]) {
      const c = { ...next.checkpoints[sel.index] }; c.z += 5; next.checkpoints.push(c);
      commit(next); setSel({ kind: "checkpoint", index: next.checkpoints.length - 1 });
    }
  }, [sel, scene, commit]);
  const remove = useCallback(() => {
    if (!sel || sel.kind === "spawn") return;
    const next = clone(scene);
    if (sel.kind === "platform") next.platforms.splice(sel.index, 1);
    else if (sel.kind === "checkpoint") next.checkpoints.splice(sel.index, 1);
    else if (sel.kind === "object") next.objects.splice(sel.index, 1);
    else if (sel.kind === "trigger") next.triggers.splice(sel.index, 1);
    else if (sel.kind === "finish") next.finish = null;
    commit(next); setSel(null);
  }, [sel, scene, commit]);

  useEffect(() => {
    const typing = (e: KeyboardEvent) =>
      /INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement)?.tagName ?? "");
    const down = (e: KeyboardEvent) => { playerRef.current.keys[e.key.toLowerCase()] = true;
      if (typing(e)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") { e.preventDefault(); duplicate(); }
      else if ((e.key === "Delete" || e.key === "Backspace") && !preview) { e.preventDefault(); remove(); } };
    const up = (e: KeyboardEvent) => { playerRef.current.keys[e.key.toLowerCase()] = false; };
    window.addEventListener("keydown", down); window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, [undo, redo, duplicate, remove, preview]);

  const inPoly = (x: number, y: number, pts: Pt2[]) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].sx, yi = pts[i].sy, xj = pts[j].sx, yj = pts[j].sy;
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    } return inside;
  };
  const onDown = (e: React.MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let hit: Sel = null;
    for (let i = polysRef.current.length - 1; i >= 0; i--)
      if (inPoly(x, y, polysRef.current[i].pts)) { hit = polysRef.current[i].sel; break; }
    if (hit && e.button === 0 && !e.shiftKey && !preview) {
      setSel(hit);
      dragRef.current = { mode: "move", x: e.clientX, y: e.clientY, moved: false, start: clone(scene), hit };
    } else dragRef.current = { mode: e.shiftKey ? "pan" : "orbit", x: e.clientX, y: e.clientY,
      moved: false, start: clone(scene), hit };
  };
  const onMove = (e: React.MouseEvent) => {
    const d = dragRef.current; if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y; d.x = e.clientX; d.y = e.clientY;
    if (Math.abs(dx) + Math.abs(dy) > 0) d.moved = true;
    const cam = camRef.current;
    if (d.mode === "orbit") { cam.yaw += dx * 0.008; cam.pitch = Math.max(0.2, Math.min(1.4, cam.pitch + dy * 0.005)); }
    else if (d.mode === "pan") { cam.cx += dx; cam.cy += dy; }
    else if (d.mode === "move" && sel) {
      // screen delta -> XZ plane (approx inverse of projection)
      const s = cam.zoom, c = Math.cos(cam.yaw), sn = Math.sin(cam.yaw);
      const rx = dx / s, rz = dy / (s * Math.sin(cam.pitch));
      const wx = rx * c + rz * sn, wz = -rx * sn + rz * c;
      const next = clone(scene);
      const target: { x: number; z: number } | null =
        sel.kind === "platform" ? next.platforms[sel.index] ?? null
        : sel.kind === "finish" ? next.finish
        : sel.kind === "object" ? next.objects[sel.index] ?? null
        : sel.kind === "trigger" ? next.triggers[sel.index] ?? null
        : sel.kind === "checkpoint" ? next.checkpoints[sel.index] ?? null
        : next.spawn;
      if (target) { target.x += wx; target.z += wz;
        if (snap) { target.x = Math.round(target.x); target.z = Math.round(target.z); }
        setScene(next); }
    }
  };
  const onUp = () => {
    const d = dragRef.current;
    if (d?.mode === "move" && d.moved) {
      undoRef.current.push(d.start); if (undoRef.current.length > 60) undoRef.current.shift();
      redoRef.current = []; force((n) => n + 1);
    } else if (d && !d.moved && !d.hit && d.mode === "orbit") setSel(null);
    dragRef.current = null;
  };

  const applyTemplate = (name: string) => {
    const make = TEMPLATES[name]; if (!make) return;
    if (!confirm(`Replace the current scene with the "${name}" template? (Undo can bring it back.)`)) return;
    const next = make();
    commit(next); setSel(null);
    const declared = sceneLobbySize(next);
    if (declared !== null) setLobbySize(declared);
    camRef.current = { yaw: 0.6, pitch: 0.9, zoom: 14, cx: 0, cy: 60, tx: 0, tz: 10 };
    setNotice(`Template "${name}" loaded (scene format v4).`);
  };

  const deploy = async (publish: boolean) => {
    if (!game) return;
    if (errors.length) { setError(errors.join(" ")); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const size = Math.max(1, Math.min(50, Math.round(lobbySize) || 1));
      if (size !== game.max_players)
        await api.updateGame(game.id, { maxPlayers: size });
      const manifest = { title: game.title, version, maxPlayers: size,
        characterSystem: { protected: true, characters: ["boy", "girl"],
          movement: "platform-controlled", animation: "platform-controlled" } };
      const out = serialize(scene);
      if (out.systems?.growGrid) out.systems = { ...out.systems,
        growGrid: { ...out.systems.growGrid,
          multiplayer: { enabled: true,
            ...out.systems.growGrid.multiplayer, maxPlayers: size } } };
      // Runtime program: sync the developer-chosen lobby size into
      // runtime.multiplayer when the game declares it.
      if (out.runtime?.multiplayer) out.runtime = { ...out.runtime,
        multiplayer: { ...out.runtime.multiplayer, maxPlayers: size } };
      const r = await api.deployVersion(game.id, version, manifest, out, langMode === "visual"
        ? { language: "visual", graph: JSON.parse(visualGraph) }
        : { language: langMode, source: code });
      let publishNote = "";
      if (publish) {
        const pr = await api.publishVersion(game.id, r.version.id);
        publishNote = pr.published
          ? " Published — players get it in the app."
          : " Publish requested — an admin must approve it before players get it.";
      }
      setNotice(publish
        ? `Version ${version} deployed (scene v4).${publishNote}`
        : `Version ${version} deployed (scene v4, in review). Submit its source for audit below, then request publish — an admin approves before it goes live.`);
      setVersion(nextVersion(version)); loadGames().catch(() => {});
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const exportJson = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(serialize(scene), null, 2)], { type: "application/json" }));
    a.download = `${game?.title ?? "scene"}.scene.json`; a.click();
  };
  const importJson = (f: File | undefined) => { if (!f) return;
    f.text().then((t) => { const raw: unknown = JSON.parse(t); const s = normalize(raw);
      if (s) { commit(s); setSel(null);
        const declared = sceneLobbySize(s);
        if (declared !== null) setLobbySize(declared);
        setNotice(rawVersion(raw) === 4 ? "Scene v4 imported." : "Scene imported and migrated to v4."); }
      else setError("Not a valid 3D scene JSON (format \"3d\", version ≤ 4)."); })
      .catch(() => setError("Could not read that file.")); };

  if (!authChecked) return <div className="gate">Loading Studio…</div>;
  if (!user) return (
    <div className="gate"><div className="card">
      <h1>🎮 GameVerse Studio</h1><p>Log in with your GameVerse account.</p>
      <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" placeholder="Password" value={password}
        onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="err">{error}</p>}
      <button className="primary" onClick={async () => { setError("");
        try { setUser((await api.login(email, password)).user); }
        catch (e) { setError((e as Error).message); } }}>Log in</button>
      <a href="/">← Back to website</a>
    </div></div>);
  if (!user.developerEnabled) return (
    <div className="gate"><div className="card">
      <h1>🎮 GameVerse Studio</h1>
      <p>Developer access is not enabled on <b>{user.username}</b> yet. Same account — no second account needed.</p>
      {error && <p className="err">{error}</p>}
      <button className="primary" onClick={async () => { try {
        await api.enableDeveloper(); setUser({ ...user, developerEnabled: true }); }
        catch (e) { setError((e as Error).message); } }}>Enable developer access</button>
    </div></div>);

  const numField = (label: string, value: number, on: (v: number) => void, step = 0.5) => (
    <label key={label}>{label}<input type="number" step={step} value={Number(value.toFixed(2))}
      onChange={(e) => on(Number(e.target.value))} /></label>);
  const selField = <T extends string>(label: string, value: T, options: readonly T[],
      on: (v: T) => void) => (
    <label key={label}>{label}<select value={value} onChange={(e) => on(e.target.value as T)}>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}</select></label>);
  const canDuplicate = !!sel && sel.kind !== "finish" && sel.kind !== "spawn";
  const objectGroups = OBJECT_TYPES
    .map((type) => ({ type, items: scene.objects.map((o, i) => ({ o, i })).filter(({ o }) => o.type === type) }))
    .filter((g) => g.items.length > 0);

  return (
    <div className="studio">
      <header>
        <b>🎮 GameVerse Studio</b><span className="badge">scene v4</span>
        <select value={gameId} onChange={(e) => setGameId(e.target.value)}>
          {games.length === 0 && <option value="">No games yet</option>}
          {games.map((g) => <option key={g.id} value={g.id}>
            {g.title} ({g.status}{g.current_version ? ` v${g.current_version}` : ""})</option>)}
        </select>
        <input placeholder="New game title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
        <button onClick={async () => { if (!newTitle.trim()) return;
          try { const r = await api.createGame(newTitle.trim(), "", "obby");
            setNewTitle(""); await loadGames(); setGameId(r.game.id); setNotice("Draft created."); }
          catch (e) { setError((e as Error).message); } }}>+ Create</button>
        <span className="spacer" />
        <span className="muted">{user.username} · Boy/Girl protected · Controls engine-controlled</span>
        <a href="/developer">Dashboard</a><a href="/">Website</a>
      </header>
      <div className="toolbar">
        <select value="" onChange={(e) => applyTemplate(e.target.value)} title="Load a template scene">
          <option value="">📐 Templates…</option>
          {Object.keys(TEMPLATES).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <button onClick={() => applyTemplate("Farm")}
          title="Create a Farm game declaring the generic growGrid system: 12 cells, buy/sell stations, building, 10 item kinds, Farm Coins">
          🌾 Farming template</button>
        <button onClick={() => applyTemplate("Runtime")}
          title="Create a game declaring a generic scene.runtime program: entities/components, input actions, HUD elements, quest, dialogue, vehicle, projectile, economy, multiplayer and save">
          ⚙️ Runtime template</button>
        <button onClick={addPlatform}>+ Platform</button>
        <button onClick={addCheckpoint}>+ Checkpoint</button>
        <button onClick={addTrigger}>⚡ + Trigger</button>
        {!scene.finish && <button onClick={addFinish}>🏁 + Finish</button>}
        <button onClick={duplicate} disabled={!canDuplicate}>Duplicate</button>
        <button onClick={remove} disabled={!sel || sel.kind === "spawn"}>Delete</button>
        <button onClick={undo} disabled={!undoRef.current.length}>↩ Undo</button>
        <button onClick={redo} disabled={!redoRef.current.length}>↪ Redo</button>
        <label className="check"><input type="checkbox" checked={snap}
          onChange={(e) => setSnap(e.target.checked)} /> Snap</label>
        <button className={preview ? "primary" : ""} onClick={() => {
          playerRef.current = { x: scene.spawn.x, y: scene.spawn.y + 1, z: scene.spawn.z, vy: 0, keys: {} };
          setPreview(!preview); }}>{preview ? "■ Stop test" : "▶ Test preview"}</button>
        <button onClick={() => { if (gameId) localStorage.setItem(`gv_studio_${gameId}`, JSON.stringify(serialize(scene)));
          setNotice("Draft saved on this device (autosave on)."); }}>Save draft</button>
        <button onClick={exportJson}>Export JSON</button>
        <label className="filebtn">Import<input type="file" accept=".json" hidden
          onChange={(e) => importJson(e.target.files?.[0])} /></label>
        <span className="spacer" />
        <label title="Players per lobby — your choice, 1 (solo) to 50. Backend fills/merges lobbies at this size.">
          Lobby size (1-50) <input className="ver" type="number" min={1} max={50}
            value={lobbySize}
            onChange={(e) => setLobbySize(Number(e.target.value))} /></label>
        <label>Version <input className="ver" value={version} onChange={(e) => setVersion(e.target.value)} /></label>
        <button disabled={busy || !game} onClick={() => deploy(false)}>Deploy</button>
        <button className="primary" disabled={busy || !game} onClick={() => deploy(true)}>
          {busy ? "Working…" : "Deploy + Request publish"}</button>
      </div>
      {(notice || error || errors.length > 0) && <div className="msgs">
        {notice && <span className="ok">{notice}</span>}
        {error && <span className="err">{error}</span>}
        {errors.map((e) => <span key={e} className="err">⚠ {e}</span>)}
      </div>}
      <main>
        <aside className="left">
          <h3>Object palette</h3>
          <div className="palette">
            {OBJECT_TYPES.map((type) => (
              <button key={type} onClick={() => addObject(type)}
                title={`Add ${type} (${OBJECT_DEFAULTS[type].solid ? "solid" : "non-solid"}, onTouch: ${OBJECT_DEFAULTS[type].logic.onTouch}, animation: ${OBJECT_DEFAULTS[type].animation.kind})`}>
                <span>{ICONS[type]}</span>{type}</button>))}
          </div>
          <h3>Hierarchy</h3>
          <button className={sel?.kind === "spawn" ? "on" : ""} onClick={() => setSel({ kind: "spawn", index: 0 })}>🟢 Spawn</button>
          {scene.finish
            ? <button className={sel?.kind === "finish" ? "on" : ""} onClick={() => setSel({ kind: "finish", index: 0 })}>🏁 Finish</button>
            : <p className="muted">No finish gate{scene.rules.winCondition === "finish" ? " (required!)" : " (not required)"}</p>}
          <h4>Platforms ({scene.platforms.length})</h4>
          {scene.platforms.map((p, i) => (
            <button key={i} className={sel?.kind === "platform" && sel.index === i ? "on" : ""}
              onClick={() => setSel({ kind: "platform", index: i })}>
              <i style={{ background: p.color || "#7c3aed" }} /> Platform {i + 1}
              <small>{p.x.toFixed(0)},{p.y.toFixed(0)},{p.z.toFixed(0)}</small></button>))}
          {scene.checkpoints.length > 0 && <h4>Checkpoints ({scene.checkpoints.length})</h4>}
          {scene.checkpoints.map((c, i) => (
            <button key={`c${i}`} className={sel?.kind === "checkpoint" && sel.index === i ? "on" : ""}
              onClick={() => setSel({ kind: "checkpoint", index: i })}>🔵 Checkpoint {i + 1}</button>))}
          {scene.objects.length > 0 && <h4>Objects ({scene.objects.length}/2000)</h4>}
          {objectGroups.map((g) => (
            <React.Fragment key={g.type}>
              <h5>{ICONS[g.type]} {g.type} × {g.items.length}</h5>
              {g.items.map(({ o, i }) => (
                <button key={o.id} className={sel?.kind === "object" && sel.index === i ? "on" : ""}
                  onClick={() => setSel({ kind: "object", index: i })}>
                  <i style={{ background: o.color }} /> {o.type} {i + 1}
                  <small>{o.x.toFixed(0)},{o.y.toFixed(0)},{o.z.toFixed(0)}</small></button>))}
            </React.Fragment>))}
          {scene.triggers.length > 0 && <h4>Triggers ({scene.triggers.length})</h4>}
          {scene.triggers.map((t, i) => (
            <button key={`t${i}`} className={sel?.kind === "trigger" && sel.index === i ? "on" : ""}
              onClick={() => setSel({ kind: "trigger", index: i })}>
              ⚡ Trigger {i + 1} <small>{t.action} r{t.r}</small></button>))}
          <p className="muted">{scene.platforms.length} platforms · {scene.objects.length} objects ·{" "}
            {scene.checkpoints.length} checkpoints · {scene.triggers.length} triggers</p>
          <p className="muted">Click to select · drag selected to move (XZ) · drag empty space to orbit ·
            Shift+drag pan · wheel zoom · Ctrl+D duplicate · Del delete · Ctrl+Z undo</p>
        </aside>
        <section className="viewport">
          <canvas ref={canvasRef} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp}
            onMouseLeave={onUp}
            onWheel={(e) => { camRef.current.zoom = Math.max(3, Math.min(60,
              camRef.current.zoom * (e.deltaY < 0 ? 1.12 : 0.89))); }} />
          {preview && <div className="previewTag">TEST PREVIEW — WASD move · Space jump (simplified editor test; real gameplay + engine controls in Android app)</div>}
        </section>
        <aside className="right">
          <h3>Properties</h3>
          {!sel && <p className="muted">Select a platform, object, trigger, checkpoint, spawn or finish —
            or add an object from the palette.</p>}
          {selectedPlatform && <>
            <p><b>{sel?.kind === "finish" ? "🏁 Finish gate" : `Platform ${(sel?.index ?? 0) + 1}`}</b></p>
            <div className="grid">
              {numField("X", selectedPlatform.x, (v) => editPlatform({ x: v }))}
              {numField("Y (base)", selectedPlatform.y, (v) => editPlatform({ y: v }))}
              {numField("Z", selectedPlatform.z, (v) => editPlatform({ z: v }))}
              {numField("Width", selectedPlatform.w, (v) => editPlatform({ w: Math.max(0.1, v) }))}
              {numField("Depth", selectedPlatform.d, (v) => editPlatform({ d: Math.max(0.1, v) }))}
              {numField("Height", selectedPlatform.h, (v) => editPlatform({ h: Math.max(0.1, v) }))}
            </div>
            <label>Color<input type="color" value={selectedPlatform.color || "#7c3aed"}
              onChange={(e) => editPlatform({ color: e.target.value })} /></label>
            <p className="muted">Top surface Y = {(selectedPlatform.y + selectedPlatform.h).toFixed(2)}</p>
          </>}
          {(sel?.kind === "spawn" || sel?.kind === "checkpoint") &&
            (sel.kind === "spawn" ? scene.spawn : scene.checkpoints[sel.index]) && <>
            <p><b>{sel.kind === "spawn" ? "🟢 Spawn" : `🔵 Checkpoint ${sel.index + 1}`}</b></p>
            <div className="grid">
              {numField("X", (sel.kind === "spawn" ? scene.spawn : scene.checkpoints[sel.index]).x, (v) => editPoint({ x: v }))}
              {numField("Y", (sel.kind === "spawn" ? scene.spawn : scene.checkpoints[sel.index]).y, (v) => editPoint({ y: v }))}
              {numField("Z", (sel.kind === "spawn" ? scene.spawn : scene.checkpoints[sel.index]).z, (v) => editPoint({ z: v }))}
            </div>
          </>}
          {selectedObject && <>
            <p><b>{ICONS[selectedObject.type]} {selectedObject.type} {(sel?.index ?? 0) + 1}</b>
              <small className="muted"> {selectedObject.id}</small></p>
            {selField("Type", selectedObject.type, OBJECT_TYPES,
              (v) => editObject({ type: v }))}
            <div className="grid">
              {numField("X", selectedObject.x, (v) => editObject({ x: v }))}
              {numField("Y (centre)", selectedObject.y, (v) => editObject({ y: v }))}
              {numField("Z", selectedObject.z, (v) => editObject({ z: v }))}
              {numField("Size X", selectedObject.sx, (v) => editObject({ sx: Math.max(0.05, v) }), 0.1)}
              {numField("Size Y", selectedObject.sy, (v) => editObject({ sy: Math.max(0.05, v) }), 0.1)}
              {numField("Size Z", selectedObject.sz, (v) => editObject({ sz: Math.max(0.05, v) }), 0.1)}
              {numField("Rotation Y°", selectedObject.rotY, (v) => editObject({ rotY: v }), 5)}
            </div>
            <label>Color<input type="color" value={selectedObject.color}
              onChange={(e) => editObject({ color: e.target.value })} /></label>
            <label>Texture</label>
            <div className="textures">
              {TEXTURES.map((t) => (
                <button key={t} className={selectedObject.texture === t ? "on" : ""}
                  onClick={() => editObject({ texture: t })}>{t}</button>))}
            </div>
            <label className="check"><input type="checkbox" checked={selectedObject.solid}
              onChange={(e) => editObject({ solid: e.target.checked })} /> Solid (collides / can stand on)</label>
            <h4>Object animation</h4>
            <div className="grid">
              {selField("Kind", selectedObject.animation.kind, ANIM_KINDS,
                (v) => editObject({ animation: { kind: v } }))}
              {selField("Axis", selectedObject.animation.axis, ["x", "y", "z"] as const,
                (v) => editObject({ animation: { axis: v } }))}
              {numField("Distance", selectedObject.animation.distance,
                (v) => editObject({ animation: { distance: v } }), 0.1)}
              {numField(selectedObject.animation.kind === "spin" ? "Speed (deg/sec)" : "Speed (units/sec)",
                selectedObject.animation.speed,
                (v) => editObject({ animation: { speed: Math.max(0, v) } }),
                selectedObject.animation.kind === "spin" ? 10 : 0.1)}
            </div>
            <h4>Logic (on touch)</h4>
            <div className="grid">
              {selField("On touch", selectedObject.logic.onTouch, ON_TOUCH,
                (v) => editObject({ logic: { onTouch: v } }))}
              {numField("Amount", selectedObject.logic.amount,
                (v) => editObject({ logic: { amount: v } }), 1)}
            </div>
            <label>Message<input value={selectedObject.logic.message}
              placeholder="Shown on touch (message / teleport)"
              onChange={(e) => editObject({ logic: { message: e.target.value } })} /></label>
            <label>Teleport target (destination object)
              <select value={selectedObject.logic.target}
                onChange={(e) => editObject({ logic: { target: e.target.value } })}>
                <option value="">— none —</option>
                {selectedObject.logic.target &&
                  !scene.objects.some((o) => o.id === selectedObject.logic.target) &&
                  <option value={selectedObject.logic.target}>{selectedObject.logic.target} (missing)</option>}
                {scene.objects.filter((o) => o.id !== selectedObject.id).map((o) => (
                  <option key={o.id} value={o.id}>{ICONS[o.type]} {o.type} — {o.id}</option>))}
              </select></label>
            <label>Target object id<input value={selectedObject.logic.target}
              placeholder="destination object id"
              onChange={(e) => editObject({ logic: { target: e.target.value } })} /></label>
          </>}
          {selectedTrigger && <>
            <p><b>⚡ Trigger {(sel?.index ?? 0) + 1}</b></p>
            <div className="grid">
              {numField("X", selectedTrigger.x, (v) => editTrigger({ x: v }))}
              {numField("Y", selectedTrigger.y, (v) => editTrigger({ y: v }))}
              {numField("Z", selectedTrigger.z, (v) => editTrigger({ z: v }))}
              {numField("Radius", selectedTrigger.r, (v) => editTrigger({ r: Math.max(0.1, v) }), 0.5)}
            </div>
            {selField("Action", selectedTrigger.action,
              TRIGGER_ACTIONS, (v) => editTrigger({ action: v }))}
            <label>Message<input value={selectedTrigger.message}
              onChange={(e) => editTrigger({ message: e.target.value })} /></label>
          </>}
          {scene.runtime && (() => {
            const rt = scene.runtime;
            const count = (v: unknown) => Array.isArray(v) ? v.length : 0;
            return <>
            <h3>⚙️ Runtime program</h3>
            <p className="muted">scene.runtime v{rt.version}
              {rt.enabled === false ? " (disabled)" : ""} is preserved on
              save/export/deploy: {count(rt.entities)} entities,{" "}
              {Object.keys(rt.prefabs ?? {}).length} prefabs,{" "}
              {count(rt.inputActions)} input actions,{" "}
              {count(rt.hud?.elements)} HUD elements,{" "}
              {count(rt.quests)} quests, {count(rt.dialogues)} dialogues
              {rt.multiplayer?.maxPlayers
                ? `, lobby size ${rt.multiplayer.maxPlayers} (developer-chosen, synced on deploy)`
                : ""}. Input actions bind game logic to engine controls
              and HUD elements are game declarations — the controls
              themselves and Boy/Girl movement/animation stay
              engine/platform-controlled.</p>
            </>;
          })()}
          {scene.systems?.growGrid && (() => {
            const gg = scene.systems.growGrid;
            const buy = stationPoint(gg.stations, ["shop", "primary", "buy"]);
            const sell = stationPoint(gg.stations, ["market", "sell"]);
            const editGG = (patch: Partial<GrowGridConfig>, what: string) => {
              const next = clone(scene);
              if (next.systems?.growGrid)
                Object.assign(next.systems.growGrid, patch);
              editScene(next, what);
            };
            return <>
            <h3>🌾 GrowGrid system</h3>
            <label className="check"><input type="checkbox" checked={gg.enabled}
              onChange={(e) => editGG({ enabled: e.target.checked },
                "growgrid-enabled")} /> GrowGrid enabled</label>
            <label>Currency name<input value={gg.currencyName}
              onChange={(e) => editGG({ currencyName: e.target.value },
                "growgrid-currency")} /></label>
            <div className="grid">{numField("Starting coins", gg.startingCoins,
              (v) => editGG({ startingCoins:
                Math.min(100000, Math.max(0, Math.round(v) || 0)) },
                "growgrid-starting"), 50)}</div>
            <p className="muted">{gg.cells.length} cells
              {buy ? ` · buy station at ${buy.x},${buy.z}` : ""}
              {sell ? ` · sell station at ${sell.x},${sell.z}` : ""} ·{" "}
              {gg.itemKinds.length} item kinds (
              {gg.itemKinds.map((c) => c.name).join(", ")}).
              scene.systems.growGrid is preserved on save/export/deploy;
              system scenes need no finish gate.</p>
            </>;
          })()}
          <h3>Game rules</h3>
          {selField("Win condition", scene.rules.winCondition,
            (["finish", "collect_all", "reach_score"].includes(scene.rules.winCondition)
              ? ["finish", "collect_all", "reach_score"]
              : ["finish", "collect_all", "reach_score",
                  scene.rules.winCondition]) as WinCondition[],
            (v) => editScene({ ...clone(scene), rules: { ...scene.rules, winCondition: v } }, "rules-win"))}
          <div className="grid">
            {numField("Lives", scene.rules.lives,
              (v) => editScene({ ...clone(scene), rules: { ...scene.rules, lives: Math.max(1, Math.round(v) || 1) } }, "rules-lives"), 1)}
            {numField("Timer (sec, 0 = none)", scene.rules.timerSec,
              (v) => editScene({ ...clone(scene), rules: { ...scene.rules, timerSec: Math.max(0, v) } }, "rules-timer"), 5)}
            {numField("Score target", scene.rules.scoreTarget,
              (v) => editScene({ ...clone(scene), rules: { ...scene.rules, scoreTarget: Math.max(0, v) } }, "rules-score"), 10)}
          </div>
          <p className="muted">{scene.objects.filter((o) => o.logic.onTouch === "collect").length} collectible(s) in scene
            {scene.rules.winCondition === "collect_all" ? " — all must be collected to win." : "."}</p>
          <h3>Sky & scene</h3>
          <label>Sky color<input type="color" value={scene.sky.color}
            onChange={(e) => editScene({ ...clone(scene), sky: { ...scene.sky, color: e.target.value } }, "sky-color")} /></label>
          <label>Fog visibility distance: {scene.sky.fog === 0 ? "off (0 = no fog)" : `${Math.round(scene.sky.fog)} units`}
            <input type="range" min={0} max={220} step={5} value={Math.min(220, scene.sky.fog)}
              onChange={(e) => editScene({ ...clone(scene), sky: { ...scene.sky, fog: Number(e.target.value) } }, "sky-fog")} /></label>
          <div className="grid">{numField("Void Y", scene.voidY,
            (v) => editScene({ ...clone(scene), voidY: v }, "voidY"), 1)}</div>
          <div className="protected">
            <p>🛡️ <b>Protected character:</b> the Boy/Girl model, movement and animation are
              platform-controlled and cannot be edited by developers. There are no
              speed / jump / gravity controls in Studio.</p>
            <p>🎮 <b>Controls are engine-controlled.</b> Joystick, jump, camera, chat and
              settings buttons are provided by the GameVerse engine and cannot be
              changed, moved or removed by developers. Studio has no control/HUD editing.</p>
          </div>
        </aside>
      </main>
      <section className="codepanel">
        <h3>💻 Game logic — C++20 / C / Visual (written in Studio only)</h3>
        <p className="muted">All game logic must be C code written here. External 3D models,
          textures and sounds may be imported; code/executables may not. Server compiles to
          sandboxed bytecode and scans for malware/abnormal code — blocked code cannot publish.
          Safe subset: no pointers, files, network or syscalls. C++20 SDK:
          gv/sdk.hpp (gv::sdk::message/add_score/win…); Visual graphs compile to
          the same sandboxed IR. Full C++→WASM pipeline is in migration.</p>
        <div className="row">
          {(["cpp","c","visual"] as const).map((m) => (
            <button key={m} className={langMode === m ? "primary" : ""}
              onClick={() => { setLangMode(m); localStorage.setItem("gv_studio_lang", m); }}>
              {m === "cpp" ? "C++20" : m === "c" ? "C" : "Visual"}</button>))}
          {langMode !== "visual" && Object.keys(langMode === "cpp" ? CPP_TEMPLATES : C_TEMPLATES).map((n) => (
            <button key={n} onClick={() => setCode(
              (langMode === "cpp" ? CPP_TEMPLATES : C_TEMPLATES)[n])}>{n} template</button>))}
          {langMode === "visual" && VISUAL_NODE_TYPES.map((t) => (
            <button key={t} onClick={() => addVisualNode(t)}>+ {t}</button>))}
          {langMode === "visual" && (
            <button className={visualJson ? "primary" : ""}
              onClick={() => setVisualJson(!visualJson)}>
              {visualJson ? "🖼 Canvas view" : "{ } JSON view"}</button>)}
          <button className="primary" onClick={compileCode}>▶ Compile / Validate</button>
          <label className="filebtn">
            {assetBusy ? "Uploading assets…" : "Import assets (model/texture/sound, ≤2 MB each)"}
            <input type="file" multiple hidden disabled={assetBusy}
              accept=".glb,.gltf,.obj,.fbx,.png,.jpg,.jpeg,.webp,.wav,.mp3,.ogg"
              onChange={(e) => { const files = [...(e.target.files ?? [])];
                e.target.value = ""; importAssets(files); }} /></label>
          <button disabled={!game || assetBusy}
            onClick={() => game && loadAssets(game.id)}>↻ List assets</button>
        </div>
        {langMode === "visual" && !visualJson
          ? <VisualCanvas graphText={visualGraph} onChange={setVisual}
              onShowJson={() => setVisualJson(true)} />
          : (
        <div className="codewrap">
          <pre aria-hidden dangerouslySetInnerHTML={{ __html:
            highlightC(langMode === "visual" ? visualGraph : code) + "\n" }} />
          <textarea value={langMode === "visual" ? visualGraph : code} spellCheck={false}
            aria-label="Game logic editor"
            onChange={(e) => { if (langMode === "visual") {
                setVisual(e.target.value);
              } else { setCode(e.target.value);
                localStorage.setItem("gv_studio_code", e.target.value); } }} />
        </div>)}
        {compileOut && <pre className="compileout">{compileOut}</pre>}
        {assetOut && <pre className="compileout">{assetOut}</pre>}
        <h4>Uploaded assets{game ? ` — ${game.title}` : ""}</h4>
        {!game && <p className="muted">Select a game to see its uploaded assets.</p>}
        {game && assets === null && <p className="muted">Loading assets…</p>}
        {game && assetNote && <p className="muted">{assetNote}</p>}
        {game && assets !== null && assets.length === 0 && !assetNote &&
          <p className="muted">No assets uploaded for this game yet.</p>}
        {game && (assets ?? []).map((a, i) => (
          <div className="vedge" key={a.id ?? `${a.name}-${i}`}>
            <span>{a.name}
              {a.kind ? ` · ${a.kind}` : ""}
              {(a.contentType ?? a.content_type)
                ? ` · ${a.contentType ?? a.content_type}` : ""}
              {typeof a.size === "number"
                ? ` · ${a.size < 1024 ? `${a.size} B`
                    : `${(a.size / 1024).toFixed(1)} KB`}` : ""}
              {a.created_at ? ` · ${new Date(a.created_at).toLocaleDateString()}` : ""}
            </span>
            {a.url && <a href={a.url} target="_blank" rel="noreferrer">Open</a>}
          </div>
        ))}
      </section>
      {game && (
      <section className="codepanel auditpanel">
        <h3>🔍 Source-code audit — {game.title}</h3>
        <p className="muted">Submit a GitHub repository/archive URL, or upload
          a .zip / .tar.gz source archive (10 MB max), and the auditor checks
          that source. Reports are shown as plain text below. Publishing a
          new version needs a <b>PASS</b> audit bound to that version, then
          admin approval — select the deployed version here before submitting.</p>
        <div className="row auditrow">
          <label>Version for this audit{" "}
            <select value={auditVersionId} disabled={auditBusy}
              aria-label="Deployed version this audit is for"
              onChange={(e) => setAuditVersionId(e.target.value)}>
              <option value="">No version (advisory only — cannot publish)</option>
              {auditVersions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.version} ({v.status})</option>))}
            </select></label>
          {auditVersions.length === 0 &&
            <span className="muted">Deploy a version first to bind an audit to it.</span>}
        </div>
        {publishReviews.length > 0 && (
          <div>
            <h4>Publish approvals</h4>
            {publishReviews.map((r) => (
              <p key={r.id} className="muted">
                v{r.version ?? "?"} — <b>{r.status}</b>
                {r.status === "pending" ? " (waiting for admin approval)" : ""}
                {r.decisionNote ? ` · Admin note: ${r.decisionNote}` : ""}
              </p>))}
          </div>)}
        {auditEnabled === false && (
          <p className="auditdisabled" role="status">⚠ Auditor not configured
            yet — submissions are recorded as <b>queued (disabled)</b> and are
            <b> not audited</b> until the auditor is enabled on the server.
            Nothing here is a pass.</p>)}
        <form className="row auditrow" onSubmit={(e) => { e.preventDefault(); submitAudit(); }}>
          <input type="url" value={auditUrl} disabled={auditBusy}
            aria-label="GitHub repository or archive URL"
            placeholder="https://github.com/owner/repo  or  https://github.com/owner/repo/archive/refs/heads/main.zip"
            onChange={(e) => setAuditUrl(e.target.value)} />
          <button type="submit" className="primary"
            disabled={auditBusy || !auditUrl.trim()}>
            {auditBusy ? "Submitting…" : "Submit URL for audit"}</button>
          <button type="button" disabled={auditLoading}
            onClick={() => loadAuditReports(game.id)}>
            {auditLoading ? "Refreshing…" : "↻ Refresh reports"}</button>
        </form>
        <form className="row auditrow"
          onSubmit={(e) => { e.preventDefault(); submitAuditArchive(); }}>
          <label className="filebtn auditfile">
            {auditFile ? `📦 ${auditFile.name} (${(auditFile.size / 1048576).toFixed(2)} MB)`
              : "📦 Choose .zip / .tar.gz archive (≤10 MB)"}
            <input ref={auditFileRef} type="file" hidden disabled={auditBusy}
              accept=".zip,.tar.gz,application/zip,application/gzip,application/x-gzip"
              aria-label="Source archive (.zip or .tar.gz, 10 MB max)"
              onChange={(e) => pickAuditFile(e.target.files?.[0] ?? null)} />
          </label>
          {auditFile && (
            <button type="button" disabled={auditBusy}
              onClick={() => { pickAuditFile(null);
                if (auditFileRef.current) auditFileRef.current.value = ""; }}>
              Clear</button>)}
          <button type="submit" className="primary"
            disabled={auditBusy || !auditFile || !!auditArchiveError(auditFile)}>
            {auditBusy ? "Submitting…" : "Submit archive for audit"}</button>
        </form>
        {auditStatus && <p className="auditstatus" role="status">{auditStatus}</p>}
        <h4>Audit reports{auditHasActive ? " — updating automatically…" : ""}</h4>
        {auditReports === null && <p className="muted">Loading audit reports…</p>}
        {auditNote && <p className="muted">{auditNote}</p>}
        {auditReports !== null && auditReports.length === 0 && !auditNote &&
          <p className="muted">No audit reports for this game yet — submit a
            source URL or archive above.</p>}
        <div className="auditlist">
          {(auditReports ?? []).map((r) => {
            const sev = auditSeverityCounts(r);
            return (
            <button key={r.id} type="button"
              className={`audititem${r.id === auditSelectedId ? " on" : ""}`}
              onClick={() => selectAuditReport(r)}>
              <span>{auditStatusText(r.status)}
                {r.verdict ? ` · Verdict: ${r.verdict}` : ""}</span>
              <small>
                {auditReportDate(r)
                  ? new Date(auditReportDate(r)).toLocaleString() : r.id}
                {auditReportSource(r) ? ` · ${auditReportSource(r)}` : ""}
                {r.versionId ? " · bound to a version" : " · advisory (no version)"}
                {sev ? ` · ${sev.total} finding(s)` : ""}
                {sev && (sev.counts.critical || sev.counts.high)
                  ? ` · ${sev.counts.critical ?? 0} critical / ${sev.counts.high ?? 0} high`
                  : ""}
              </small>
            </button>);
          })}
        </div>
        {auditSelected && (() => {
          const sev = auditSeverityCounts(auditSelected);
          const tools = auditTools(auditSelected);
          const findings = auditFindings(auditSelected);
          const incompleteTools = tools.filter((t) =>
            ["skipped", "failed"].includes((t.status ?? "").toLowerCase()));
          return (
          <div className="auditdetail">
            <h4>Report — {auditStatusText(auditSelected.status)}
              {auditSelected.verdict ? ` · Verdict: ${auditSelected.verdict}` : ""}</h4>
            {auditReportSource(auditSelected) &&
              <p className="muted">Source: {auditReportSource(auditSelected)}</p>}
            {auditSelected.error &&
              <p className="err">{auditSelected.error}</p>}
            <ol className="auditstages" aria-label="Audit progress">
              {auditStages(auditSelected).map((stage) => (
                <li key={stage.label} className={`auditstage ${stage.state}`}>
                  <span className="auditstageDot" aria-hidden>
                    {stage.state === "done" ? "✓"
                      : stage.state === "failed" ? "✗"
                      : stage.state === "disabled" ? "⏸"
                      : stage.state === "current" ? "◐" : "○"}</span>
                  <span><b>{stage.label}</b>
                    {stage.detail && <small>{stage.detail}</small>}</span>
                </li>))}
            </ol>
            {tools.length > 0 && (
              <><h5>Tools ({tools.length})</h5>
                <div className="audittools">
                  {tools.map((t, i) => {
                    const ts = (t.status ?? "unknown").toLowerCase();
                    const known = ["completed", "skipped", "failed"].includes(ts)
                      ? ts : "unknown";
                    const fc = t.finding_count ?? t.findingCount;
                    return (
                    <span key={i} className={`audittool ${known}`}
                      title={[t.version, t.reason].filter(Boolean).join(" — ")}>
                      {t.name ?? `tool ${i + 1}`}: {ts}
                      {typeof fc === "number" ? ` · ${fc} finding(s)` : ""}
                      {t.reason ? ` · ${t.reason}` : ""}
                    </span>);
                  })}
                </div>
                {incompleteTools.length > 0 && !auditSelected.verdict && (
                  <p className="muted">{incompleteTools.length} tool step(s)
                    were skipped/failed, so this is not a full pass even if
                    no blocking finding is listed.</p>)}
              </>)}
            {sev && (
              <><h5>Severity counts ({sev.total} finding(s))</h5>
                <div className="auditsev">
                  {AUDIT_SEVERITIES.map((s) => (
                    <span key={s} className={`auditsevChip ${s}`}>
                      {s}: {sev.counts[s] ?? 0}</span>))}
                  {!!sev.counts.unknown && (
                    <span className="auditsevChip unknown">
                      unknown: {sev.counts.unknown}</span>)}
                </div></>)}
            {typeof auditSelected.summary === "string" && auditSelected.summary &&
              <><h5>Summary</h5><pre className="audittext">{auditSelected.summary}</pre></>}
            {auditSelected.summary && typeof auditSelected.summary === "object" &&
              <><h5>Summary</h5>
                <pre className="audittext">{JSON.stringify(auditSelected.summary, null, 2)}</pre></>}
            {findings.length > 0 && (
              <><h5>Findings ({findings.length})</h5>
                <ul className="auditfindings">
                  {findings.map((f, i) => {
                    const part = auditFindingParts(f);
                    return (
                    <li key={i} className="auditfinding">
                      <span className={`auditsevChip ${part.severity}`}>
                        {part.severity}</span>
                      <span className="auditfindingMain">
                        <b>{part.title}</b>
                        {part.where && <small>{part.where}</small>}
                        {part.meta && <small>{part.meta}</small>}
                        {part.body && <span>{part.body}</span>}
                      </span>
                    </li>);
                  })}
                </ul></>)}
            {typeof auditSelected.findings === "string" && auditSelected.findings &&
              <><h5>Findings</h5><pre className="audittext">{auditSelected.findings}</pre></>}
            {(auditSelected.status ?? "").toLowerCase() === "completed" &&
              findings.length === 0 && !sev && (
              <p className="muted">The auditor reported no findings for this
                submission. That means these tools found nothing blocking —
                not a guarantee the source is safe.</p>)}
            {auditReportMarkdown(auditSelected) &&
              <><h5>Report (markdown, shown as text)</h5>
                <pre className="audittext">{auditReportMarkdown(auditSelected)}</pre></>}
            {!auditSelected.summary && !findings.length && !tools.length &&
              !(typeof auditSelected.findings === "string" && auditSelected.findings) &&
              !auditReportMarkdown(auditSelected) &&
              <p className="muted">No findings, tools, summary or report text
                returned for this report yet — {auditStatusText(auditSelected.status)}</p>}
          </div>);
        })()}
      </section>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<Studio />);
