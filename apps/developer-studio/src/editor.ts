/**
 * Developer Studio editor state core.
 *
 * This is the testable model behind the (pending) visual editor UI: scene
 * hierarchy operations, selection, transform editing with snapping,
 * undo/redo, inspector property validation, the asset browser model,
 * lighting/game settings, and project serialize/deserialize built on the
 * engine scene serialization.
 *
 * Platform rules enforced here, not just documented:
 * - Only approved object kinds can be added; character kinds are rejected.
 * - Inspector edits only accept approved properties; protected character
 *   properties (model, rig, skeleton, animation, speed, controller, ...)
 *   are rejected with a clear error.
 * - Assets referencing protected platform paths are rejected.
 * - A loaded project is re-validated, including protected kinds/properties
 *   smuggled into scene node data.
 *
 * Pending (Phase 3 UI work): the visual 3D viewport, terrain sculpting,
 * drag gizmos, and wiring into the website. Nothing here renders.
 */
import { SceneNode, deserializeScene } from "../../../engine/scene/src/index.ts";
import type { SceneNodeData, Transform } from "../../../engine/scene/src/index.ts";
import {
  PLATFORM, PROTECTED_PACKAGE_PATHS, validateGameTitle,
} from "../../../packages/shared-types/src/index.ts";
import type { Vec3 } from "../../../packages/shared-types/src/index.ts";
import { emptyLogicProject, validateLogicProject } from "./logic.ts";
import type { LogicProject } from "./logic.ts";

export const ROOT_ID = "scene-root";

export type EditorObjectKind =
  | "empty" | "box" | "sphere" | "cylinder" | "platform" | "building"
  | "tree" | "road" | "decoration" | "trigger" | "checkpoint"
  | "npc-spawn" | "enemy-spawn" | "light";

export const EDITOR_OBJECT_KINDS: readonly EditorObjectKind[] = [
  "empty", "box", "sphere", "cylinder", "platform", "building", "tree",
  "road", "decoration", "trigger", "checkpoint", "npc-spawn", "enemy-spawn",
  "light",
];

export interface EditorObjectSummary {
  id: string;
  name: string;
  kind: string;
  parentId: string | null;
  depth: number;
}

// ---------------------------------------------------------------------------
// Inspector properties
// ---------------------------------------------------------------------------

type PropertyValidator = (value: unknown) => string | null;

const boolProp: PropertyValidator = (v) =>
  typeof v === "boolean" ? null : "must be true or false";
const numberIn = (min: number, max: number): PropertyValidator => (v) =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max
    ? null
    : `must be a number ${min}-${max}`;

/** Properties a developer may edit in the inspector, with validation. */
export const APPROVED_PROPERTIES: Readonly<Record<string, PropertyValidator>> = {
  visible: boolProp,
  castShadow: boolProp,
  receiveShadow: boolProp,
  color: (v) => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v)
    ? null : "must be a #rrggbb color",
  opacity: numberIn(0, 1),
  health: numberIn(1, 100000),
  damage: numberIn(0, 10000),
  interactionRadius: numberIn(0.1, 50),
  lightIntensity: numberIn(0, 10),
  label: (v) => typeof v === "string" && v.length <= 80
    ? null : "must be text up to 80 characters",
};

/** Protected character/platform properties: never editable by developers. */
export const PROTECTED_PROPERTIES: readonly string[] = [
  "characterModel", "characterType", "model", "rig", "skeleton",
  "animation", "animations", "animationLibrary", "characterSpeed",
  "walkSpeed", "runSpeed", "jumpHeight", "movementController",
  "characterController", "characterPhysics", "auth", "serverAuthority",
];

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export type AssetKind = "model" | "texture" | "audio" | "ui";
export const APPROVED_ASSET_KINDS: readonly AssetKind[] = [
  "model", "texture", "audio", "ui",
];

const ASSET_EXTENSIONS: Record<AssetKind, readonly string[]> = {
  model: [".glb", ".gltf"],
  texture: [".png", ".jpg", ".jpeg", ".webp"],
  audio: [".mp3", ".ogg", ".wav"],
  ui: [".json", ".png"],
};

export const MAX_ASSET_BYTES = 50 * 1024 * 1024;

export interface AssetEntry {
  id: string;
  name: string;
  kind: AssetKind;
  path: string;
  sizeBytes: number;
}

export function validateAssetEntry(asset: unknown): string[] {
  const problems: string[] = [];
  if (typeof asset !== "object" || asset === null) return ["Asset must be an object"];
  const o = asset as Record<string, unknown>;
  if (typeof o.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(o.id)) {
    problems.push("asset id must be 1-64 letters, numbers, _ or -");
  }
  if (typeof o.name !== "string" || o.name.trim().length === 0 || o.name.length > 80) {
    problems.push("asset name must be 1-80 characters");
  }
  if (!APPROVED_ASSET_KINDS.includes(o.kind as AssetKind)) {
    problems.push(`asset kind must be one of: ${APPROVED_ASSET_KINDS.join(", ")}`);
    return problems;
  }
  if (typeof o.path !== "string" || o.path.length === 0) {
    problems.push("asset path is required");
  } else {
    const path = o.path;
    const lower = path.toLowerCase();
    if (path.includes("..") || path.startsWith("/") || path.includes("\\")) {
      problems.push(`Unsafe asset path: ${path}`);
    }
    if (PROTECTED_PACKAGE_PATHS.some((p) => lower.includes(p))) {
      problems.push(`Protected platform asset may not be replaced: ${path}`);
    }
    const extensions = ASSET_EXTENSIONS[o.kind as AssetKind];
    if (!extensions.some((ext) => lower.endsWith(ext))) {
      problems.push(
        `${o.kind} asset path must end with one of: ${extensions.join(", ")}`,
      );
    }
  }
  if (typeof o.sizeBytes !== "number" || !Number.isFinite(o.sizeBytes) ||
      o.sizeBytes < 0 || o.sizeBytes > MAX_ASSET_BYTES) {
    problems.push(`asset sizeBytes must be 0-${MAX_ASSET_BYTES}`);
  }
  return problems;
}

export interface AssetFilter {
  kind?: AssetKind;
  query?: string;
}

/** Asset browser model: validated entries, filtered/sorted listing. */
export class AssetBrowser {
  private assets = new Map<string, AssetEntry>();

  add(asset: AssetEntry): AssetEntry {
    const problems = validateAssetEntry(asset);
    if (problems.length > 0) throw new Error(problems.join("; "));
    if (this.assets.has(asset.id)) throw new Error(`Duplicate asset id: ${asset.id}`);
    const entry = { ...asset, name: asset.name.trim() };
    this.assets.set(entry.id, entry);
    return { ...entry };
  }

  remove(id: string): boolean {
    return this.assets.delete(id);
  }

  get(id: string): AssetEntry | null {
    const entry = this.assets.get(id);
    return entry ? { ...entry } : null;
  }

  list(filter: AssetFilter = {}): AssetEntry[] {
    const query = filter.query?.trim().toLowerCase();
    return [...this.assets.values()]
      .filter((a) => !filter.kind || a.kind === filter.kind)
      .filter((a) => !query ||
        a.name.toLowerCase().includes(query) || a.path.toLowerCase().includes(query))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
      .map((a) => ({ ...a }));
  }

  get size(): number {
    return this.assets.size;
  }

  totalBytes(): number {
    return [...this.assets.values()].reduce((sum, a) => sum + a.sizeBytes, 0);
  }
}

// ---------------------------------------------------------------------------
// Lighting and game settings
// ---------------------------------------------------------------------------

export interface LightingSettings {
  ambientIntensity: number; // 0-2
  sunIntensity: number; // 0-5
  sunColor: string; // #rrggbb
  fogDensity: number; // 0-0.1
  shadows: boolean;
}

export const DEFAULT_LIGHTING: LightingSettings = {
  ambientIntensity: 0.6,
  sunIntensity: 1.2,
  sunColor: "#ffffff",
  fogDensity: 0,
  shadows: true,
};

export function validateLighting(value: unknown): string[] {
  const problems: string[] = [];
  if (typeof value !== "object" || value === null) return ["Lighting must be an object"];
  const o = value as Record<string, unknown>;
  const check = (key: string, min: number, max: number): void => {
    if (typeof o[key] !== "number" || !Number.isFinite(o[key]) ||
        (o[key] as number) < min || (o[key] as number) > max) {
      problems.push(`${key} must be a number ${min}-${max}`);
    }
  };
  check("ambientIntensity", 0, 2);
  check("sunIntensity", 0, 5);
  check("fogDensity", 0, 0.1);
  if (typeof o.sunColor !== "string" || !/^#[0-9a-fA-F]{6}$/.test(o.sunColor)) {
    problems.push("sunColor must be a #rrggbb color");
  }
  if (typeof o.shadows !== "boolean") problems.push("shadows must be true or false");
  return problems;
}

export type GameCategory =
  | "adventure" | "racing" | "roleplay" | "obby" | "shooter"
  | "simulation" | "puzzle" | "other";
export const GAME_CATEGORIES: readonly GameCategory[] = [
  "adventure", "racing", "roleplay", "obby", "shooter", "simulation",
  "puzzle", "other",
];

export type GameMode = "singleplayer" | "multiplayer" | "co-op";
export const GAME_MODES: readonly GameMode[] = [
  "singleplayer", "multiplayer", "co-op",
];

export interface GameSettings {
  title: string;
  description: string;
  category: GameCategory;
  maxPlayers: number;
  gameMode: GameMode;
}

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  title: "Untitled Game",
  description: "",
  category: "other",
  maxPlayers: 20,
  gameMode: "multiplayer",
};

export function validateGameSettings(value: unknown): string[] {
  const problems: string[] = [];
  if (typeof value !== "object" || value === null) return ["Game settings must be an object"];
  const o = value as Record<string, unknown>;
  const titleProblem = validateGameTitle(o.title);
  if (titleProblem) problems.push(titleProblem);
  if (typeof o.description !== "string" || o.description.length > 2000) {
    problems.push("description must be text up to 2000 characters");
  }
  if (!GAME_CATEGORIES.includes(o.category as GameCategory)) {
    problems.push(`category must be one of: ${GAME_CATEGORIES.join(", ")}`);
  }
  if (typeof o.maxPlayers !== "number" || !Number.isInteger(o.maxPlayers) ||
      o.maxPlayers < 1 || o.maxPlayers > PLATFORM.maxPlayersPerRoom) {
    problems.push(`maxPlayers must be an integer 1-${PLATFORM.maxPlayersPerRoom}`);
  }
  if (!GAME_MODES.includes(o.gameMode as GameMode)) {
    problems.push(`gameMode must be one of: ${GAME_MODES.join(", ")}`);
  }
  if (o.gameMode === "singleplayer" && o.maxPlayers !== 1) {
    problems.push("singleplayer games must have maxPlayers 1");
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Snapping helpers
// ---------------------------------------------------------------------------

export function snapValue(value: number, step: number): number {
  if (!Number.isFinite(value)) throw new Error("value must be finite");
  if (!Number.isFinite(step) || step <= 0) throw new Error("snap step must be > 0");
  // Round via integer arithmetic on the quotient to avoid 0.30000000004 drift.
  return Math.round((Math.round(value / step) * step) * 1e9) / 1e9;
}

export function snapVec3(vec: Vec3, step: number): Vec3 {
  return {
    x: snapValue(vec.x, step),
    y: snapValue(vec.y, step),
    z: snapValue(vec.z, step),
  };
}

// ---------------------------------------------------------------------------
// Project serialization
// ---------------------------------------------------------------------------

export interface ProjectData {
  formatVersion: 1;
  name: string;
  settings: GameSettings;
  lighting: LightingSettings;
  assets: AssetEntry[];
  logic: LogicProject;
  scene: SceneNodeData;
  nextObjectNumber: number;
}

const MAX_HISTORY = 100;
const MAX_COORDINATE = 10000;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function kindOf(node: SceneNode): string {
  return typeof node.data.kind === "string" ? node.data.kind : "empty";
}

function propertiesOf(node: SceneNode): Record<string, unknown> {
  const props = node.data.properties;
  return (typeof props === "object" && props !== null && !Array.isArray(props))
    ? props as Record<string, unknown>
    : {};
}

/** Reject protected kinds/properties smuggled into a loaded scene. */
function validateLoadedScene(root: SceneNode): void {
  root.traverse((node) => {
    if (node.id === ROOT_ID) return;
    const kind = kindOf(node);
    if (!EDITOR_OBJECT_KINDS.includes(kind as EditorObjectKind)) {
      throw new Error(
        `Scene object ${node.id} has unapproved kind "${kind}"; ` +
        `protected character objects cannot be added by developers`,
      );
    }
    for (const key of Object.keys(propertiesOf(node))) {
      if (PROTECTED_PROPERTIES.includes(key)) {
        throw new Error(
          `Scene object ${node.id} sets protected property "${key}", ` +
          `which is controlled by GameVerse`,
        );
      }
      if (!(key in APPROVED_PROPERTIES)) {
        throw new Error(`Scene object ${node.id} sets unknown property "${key}"`);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

export class DeveloperStudioEditor {
  private rootNode: SceneNode;
  private selectedId: string | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private nextObjectNumber = 1;
  private projectName: string;
  private settings: GameSettings = clone(DEFAULT_GAME_SETTINGS);
  private lighting: LightingSettings = clone(DEFAULT_LIGHTING);
  private assets = new AssetBrowser();
  private logic: LogicProject = emptyLogicProject();

  constructor(projectName = "Untitled Game") {
    this.projectName = projectName.trim() || "Untitled Game";
    this.rootNode = new SceneNode("Scene", ROOT_ID);
    this.rootNode.data = { kind: "scene" };
  }

  // -- read access -----------------------------------------------------------

  get name(): string { return this.projectName; }
  get root(): SceneNode { return this.rootNode; }
  get selection(): string | null { return this.selectedId; }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  getSettings(): GameSettings { return clone(this.settings); }
  getLighting(): LightingSettings { return clone(this.lighting); }
  getLogic(): LogicProject { return clone(this.logic); }
  listAssets(filter: AssetFilter = {}): AssetEntry[] { return this.assets.list(filter); }

  find(id: string): SceneNode | null {
    return this.rootNode.find(id);
  }

  private requireNode(id: string): SceneNode {
    const node = this.find(id);
    if (!node) throw new Error(`Scene object not found: ${id}`);
    return node;
  }

  listObjects(): EditorObjectSummary[] {
    const out: EditorObjectSummary[] = [];
    this.rootNode.traverse((node, depth) => {
      out.push({
        id: node.id,
        name: node.name,
        kind: kindOf(node),
        parentId: node.parent?.id ?? null,
        depth,
      });
    });
    return out;
  }

  select(id: string | null): void {
    if (id !== null) this.requireNode(id);
    this.selectedId = id;
  }

  getSelected(): SceneNode | null {
    return this.selectedId ? this.find(this.selectedId) : null;
  }

  // -- history ---------------------------------------------------------------

  private snapshot(): string {
    return JSON.stringify(this.toProjectData());
  }

  private pushHistory(): void {
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
  }

  private restore(snapshot: string): void {
    const data = JSON.parse(snapshot) as ProjectData;
    this.applyProjectData(data);
    if (this.selectedId && !this.find(this.selectedId)) this.selectedId = null;
  }

  undo(): boolean {
    const previous = this.undoStack.pop();
    if (previous === undefined) return false;
    this.redoStack.push(this.snapshot());
    this.restore(previous);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (next === undefined) return false;
    this.undoStack.push(this.snapshot());
    this.restore(next);
    return true;
  }

  // -- hierarchy -------------------------------------------------------------

  private freshId(base: string): string {
    let id = base;
    while (this.find(id)) id = `${base}-${this.nextObjectNumber++}`;
    return id;
  }

  addObject(
    kind: EditorObjectKind,
    name?: string,
    parentId: string = ROOT_ID,
  ): string {
    if (!EDITOR_OBJECT_KINDS.includes(kind)) {
      throw new Error(
        `Cannot add object kind "${String(kind)}": only approved kinds ` +
        `(${EDITOR_OBJECT_KINDS.join(", ")}) may be added; the default ` +
        `Boy/Girl characters are provided by GameVerse and cannot be replaced`,
      );
    }
    const parent = this.requireNode(parentId);
    const label = (name ?? kind).trim();
    if (label.length === 0 || label.length > 60) {
      throw new Error("Object name must be 1-60 characters");
    }
    this.pushHistory();
    const id = this.freshId(`obj-${this.nextObjectNumber++}`);
    const node = new SceneNode(label, id);
    node.data = { kind, properties: {} };
    parent.addChild(node);
    this.selectedId = id;
    return id;
  }

  removeObject(id: string): void {
    if (id === ROOT_ID) throw new Error("The scene root cannot be removed");
    const node = this.requireNode(id);
    this.pushHistory();
    if (this.selectedId && node.find(this.selectedId)) this.selectedId = null;
    node.removeFromParent();
  }

  renameObject(id: string, name: string): void {
    const node = this.requireNode(id);
    const label = name.trim();
    if (label.length === 0 || label.length > 60) {
      throw new Error("Object name must be 1-60 characters");
    }
    this.pushHistory();
    node.name = label;
  }

  /** Deep-copy an object (with children) as a sibling. Returns the new id. */
  duplicateObject(id: string): string {
    if (id === ROOT_ID) throw new Error("The scene root cannot be duplicated");
    const node = this.requireNode(id);
    const parent = node.parent ?? this.rootNode;
    this.pushHistory();
    const copy = deserializeScene(clone(node.serialize()));
    const remap = (n: SceneNode): void => {
      n.id = this.freshId(`${n.id}-copy`);
      n.children.forEach(remap);
    };
    remap(copy);
    copy.name = `${node.name} copy`.slice(0, 60);
    parent.addChild(copy);
    this.selectedId = copy.id;
    return copy.id;
  }

  reparentObject(id: string, newParentId: string): void {
    if (id === ROOT_ID) throw new Error("The scene root cannot be reparented");
    const node = this.requireNode(id);
    const newParent = this.requireNode(newParentId);
    if (newParent === node || node.find(newParentId)) {
      throw new Error(
        `Cannot move "${node.name}" under "${newParent.name}": ` +
        `that would create a cycle in the scene hierarchy`,
      );
    }
    if (node.parent === newParent) return;
    this.pushHistory();
    newParent.addChild(node);
  }

  // -- transform -------------------------------------------------------------

  private validateTransform(transform: Transform): void {
    for (const part of ["position", "rotation", "scale"] as const) {
      const vec = transform[part];
      for (const axis of ["x", "y", "z"] as const) {
        if (!Number.isFinite(vec[axis])) {
          throw new Error(`transform.${part}.${axis} must be finite`);
        }
      }
    }
    for (const axis of ["x", "y", "z"] as const) {
      if (Math.abs(transform.position[axis]) > MAX_COORDINATE) {
        throw new Error(`position.${axis} must be within ±${MAX_COORDINATE}`);
      }
      if (transform.scale[axis] < 0.01 || transform.scale[axis] > 1000) {
        throw new Error(`scale.${axis} must be 0.01-1000`);
      }
    }
  }

  /**
   * Set (parts of) an object's transform. With `snapStep`, position values
   * are snapped to that grid step (rotation/scale snapping use their own
   * steps when provided).
   */
  setTransform(
    id: string,
    partial: Partial<Transform>,
    options: { snapStep?: number; rotationSnapStep?: number; scaleSnapStep?: number } = {},
  ): Transform {
    const node = this.requireNode(id);
    const next: Transform = clone(node.transform);
    if (partial.position) {
      next.position = options.snapStep
        ? snapVec3(partial.position, options.snapStep)
        : { ...partial.position };
    }
    if (partial.rotation) {
      next.rotation = options.rotationSnapStep
        ? snapVec3(partial.rotation, options.rotationSnapStep)
        : { ...partial.rotation };
    }
    if (partial.scale) {
      next.scale = options.scaleSnapStep
        ? snapVec3(partial.scale, options.scaleSnapStep)
        : { ...partial.scale };
    }
    this.validateTransform(next);
    this.pushHistory();
    node.transform = next;
    return clone(next);
  }

  moveObject(id: string, delta: Vec3, snapStep?: number): Transform {
    const node = this.requireNode(id);
    const p = node.transform.position;
    return this.setTransform(id, {
      position: { x: p.x + delta.x, y: p.y + delta.y, z: p.z + delta.z },
    }, { snapStep });
  }

  rotateObject(id: string, deltaRadians: Vec3, snapStepRadians?: number): Transform {
    const node = this.requireNode(id);
    const r = node.transform.rotation;
    return this.setTransform(id, {
      rotation: { x: r.x + deltaRadians.x, y: r.y + deltaRadians.y, z: r.z + deltaRadians.z },
    }, { rotationSnapStep: snapStepRadians });
  }

  scaleObject(id: string, scale: Vec3, snapStep?: number): Transform {
    return this.setTransform(id, { scale }, { scaleSnapStep: snapStep });
  }

  // -- inspector -------------------------------------------------------------

  getProperties(id: string): Record<string, unknown> {
    return clone(propertiesOf(this.requireNode(id)));
  }

  setProperty(id: string, property: string, value: unknown): void {
    const node = this.requireNode(id);
    if (PROTECTED_PROPERTIES.includes(property)) {
      throw new Error(
        `Property "${property}" is part of the protected GameVerse character ` +
        `system and cannot be changed by developers`,
      );
    }
    const validator = APPROVED_PROPERTIES[property];
    if (!validator) {
      throw new Error(
        `Property "${property}" is not an approved inspector property ` +
        `(approved: ${Object.keys(APPROVED_PROPERTIES).join(", ")})`,
      );
    }
    const problem = validator(value);
    if (problem) throw new Error(`Property "${property}" ${problem}`);
    this.pushHistory();
    node.data = { ...node.data, properties: { ...propertiesOf(node), [property]: value } };
  }

  // -- assets, lighting, settings, logic --------------------------------------

  addAsset(asset: AssetEntry): AssetEntry {
    const problems = validateAssetEntry(asset);
    if (problems.length > 0) throw new Error(problems.join("; "));
    if (this.assets.get(asset.id)) throw new Error(`Duplicate asset id: ${asset.id}`);
    this.pushHistory();
    return this.assets.add(asset);
  }

  removeAsset(id: string): boolean {
    if (!this.assets.get(id)) return false;
    this.pushHistory();
    return this.assets.remove(id);
  }

  setLighting(partial: Partial<LightingSettings>): LightingSettings {
    const next = { ...this.lighting, ...partial };
    const problems = validateLighting(next);
    if (problems.length > 0) throw new Error(problems.join("; "));
    this.pushHistory();
    this.lighting = next;
    return clone(next);
  }

  setSettings(partial: Partial<GameSettings>): GameSettings {
    const next = { ...this.settings, ...partial };
    const problems = validateGameSettings(next);
    if (problems.length > 0) throw new Error(problems.join("; "));
    this.pushHistory();
    this.settings = next;
    if (partial.title) this.projectName = partial.title.trim();
    return clone(next);
  }

  setLogic(logic: LogicProject): void {
    const objectIds = this.listObjects().map((o) => o.id);
    const problems = validateLogicProject(logic, { objectIds });
    if (problems.length > 0) {
      throw new Error(`Invalid logic project: ${problems.join("; ")}`);
    }
    this.pushHistory();
    this.logic = clone(logic);
  }

  // -- project serialization ---------------------------------------------------

  toProjectData(): ProjectData {
    return {
      formatVersion: 1,
      name: this.projectName,
      settings: clone(this.settings),
      lighting: clone(this.lighting),
      assets: this.assets.list(),
      logic: clone(this.logic),
      scene: this.rootNode.serialize(),
      nextObjectNumber: this.nextObjectNumber,
    };
  }

  serializeProject(): string {
    return JSON.stringify(this.toProjectData());
  }

  private applyProjectData(data: ProjectData): void {
    this.projectName = data.name;
    this.settings = clone(data.settings);
    this.lighting = clone(data.lighting);
    this.assets = new AssetBrowser();
    for (const asset of data.assets) this.assets.add(asset);
    this.logic = clone(data.logic);
    this.rootNode = deserializeScene(clone(data.scene));
    this.nextObjectNumber = data.nextObjectNumber;
  }

  /** Load a project (JSON string or parsed object) with full validation. */
  loadProject(input: string | unknown): void {
    const data = parseProjectData(input);
    this.pushHistory();
    this.applyProjectData(data);
    this.selectedId = null;
  }

  static deserializeProject(input: string | unknown): DeveloperStudioEditor {
    const data = parseProjectData(input);
    const editor = new DeveloperStudioEditor(data.name);
    editor.applyProjectData(data);
    return editor;
  }
}

function parseProjectData(input: string | unknown): ProjectData {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new Error("Project data is not valid JSON");
    }
  }
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Project data must be an object");
  }
  const o = raw as Record<string, unknown>;
  if (o.formatVersion !== 1) throw new Error("Project formatVersion must be 1");
  if (typeof o.name !== "string" || o.name.trim().length === 0) {
    throw new Error("Project name is required");
  }
  const settingsProblems = validateGameSettings(o.settings);
  if (settingsProblems.length > 0) {
    throw new Error(`Invalid game settings: ${settingsProblems.join("; ")}`);
  }
  const lightingProblems = validateLighting(o.lighting);
  if (lightingProblems.length > 0) {
    throw new Error(`Invalid lighting: ${lightingProblems.join("; ")}`);
  }
  if (!Array.isArray(o.assets)) throw new Error("Project assets must be an array");
  const browser = new AssetBrowser();
  for (const asset of o.assets) browser.add(asset as AssetEntry);

  const scene = deserializeScene(o.scene);
  if (scene.id !== ROOT_ID) {
    throw new Error(`Project scene root id must be "${ROOT_ID}"`);
  }
  validateLoadedScene(scene);

  const logic = (o.logic ?? emptyLogicProject()) as LogicProject;
  const objectIds: string[] = [];
  scene.traverse((node) => objectIds.push(node.id));
  const logicProblems = validateLogicProject(logic, { objectIds });
  if (logicProblems.length > 0) {
    throw new Error(`Invalid logic project: ${logicProblems.join("; ")}`);
  }
  const nextObjectNumber =
    typeof o.nextObjectNumber === "number" && o.nextObjectNumber >= 1
      ? Math.trunc(o.nextObjectNumber)
      : 1;
  return {
    formatVersion: 1,
    name: o.name,
    settings: o.settings as GameSettings,
    lighting: o.lighting as LightingSettings,
    assets: browser.list(),
    logic: clone(logic),
    scene: scene.serialize(),
    nextObjectNumber,
  };
}
