/** Scene graph: transform hierarchy with validated JSON serialization. */
import { vec3, mat4Compose, mat4Multiply, mat4Identity, mat4TransformPoint, isFiniteVec3 } from "../../core/src/index.ts";
import type { Mat4, Vec3 } from "../../core/src/index.ts";

export interface Transform { position: Vec3; rotation: Vec3; scale: Vec3 }
export const identityTransform = (): Transform =>
  ({ position: vec3(), rotation: vec3(), scale: vec3(1, 1, 1) });

export interface SceneNodeData {
  id: string; name: string; transform: Transform;
  data?: Record<string, unknown>; children: SceneNodeData[];
}

let autoId = 0;
export class SceneNode {
  id: string;
  name: string;
  transform: Transform;
  data: Record<string, unknown>;
  parent: SceneNode | null = null;
  readonly children: SceneNode[] = [];
  constructor(name = "Node", id?: string) {
    this.name = name;
    this.id = id ?? `node-${++autoId}`;
    this.transform = identityTransform();
    this.data = {};
  }
  addChild(child: SceneNode): SceneNode {
    if (child === this) throw new Error("A node cannot be its own child");
    child.removeFromParent();
    child.parent = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: SceneNode): boolean {
    const i = this.children.indexOf(child);
    if (i < 0) return false;
    this.children.splice(i, 1);
    child.parent = null;
    return true;
  }
  removeFromParent(): void { this.parent?.removeChild(this); }
  find(id: string): SceneNode | null {
    if (this.id === id) return this;
    for (const c of this.children) { const hit = c.find(id); if (hit) return hit; }
    return null;
  }
  traverse(fn: (node: SceneNode, depth: number) => void, depth = 0): void {
    fn(this, depth);
    for (const c of this.children) c.traverse(fn, depth + 1);
  }
  localMatrix(): Mat4 {
    const t = this.transform;
    return mat4Compose(t.position, t.rotation, t.scale);
  }
  worldMatrix(): Mat4 {
    return this.parent
      ? mat4Multiply(this.parent.worldMatrix(), this.localMatrix())
      : this.localMatrix();
  }
  worldPosition(): Vec3 { return mat4TransformPoint(this.worldMatrix(), vec3()); }
  serialize(): SceneNodeData {
    const t = this.transform;
    return {
      id: this.id, name: this.name,
      transform: {
        position: { ...t.position }, rotation: { ...t.rotation }, scale: { ...t.scale },
      },
      data: JSON.parse(JSON.stringify(this.data)) as Record<string, unknown>,
      children: this.children.map((c) => c.serialize()),
    };
  }
}

const MAX_NODES = 10000;
const MAX_DEPTH = 64;
function readVec3(v: unknown, label: string): Vec3 {
  if (typeof v !== "object" || v === null) throw new Error(`${label} must be an object`);
  const o = v as Record<string, unknown>;
  const out = vec3(o.x as number, o.y as number, o.z as number);
  if (!isFiniteVec3(out)) throw new Error(`${label} must have finite x/y/z`);
  return out;
}
/** Deserialize with validation: unique ids, finite transforms, bounded size. */
export function deserializeScene(input: unknown): SceneNode {
  const seen = new Set<string>();
  let count = 0;
  const build = (v: unknown, depth: number): SceneNode => {
    if (depth > MAX_DEPTH) throw new Error("Scene is nested too deeply");
    if (++count > MAX_NODES) throw new Error("Scene has too many nodes");
    if (typeof v !== "object" || v === null) throw new Error("Scene node must be an object");
    const o = v as Record<string, unknown>;
    if (typeof o.id !== "string" || !o.id) throw new Error("Scene node id is required");
    if (seen.has(o.id)) throw new Error(`Duplicate scene node id: ${o.id}`);
    seen.add(o.id);
    if (typeof o.name !== "string") throw new Error("Scene node name must be a string");
    const node = new SceneNode(o.name, o.id);
    const t = (typeof o.transform === "object" && o.transform !== null)
      ? o.transform as Record<string, unknown> : {};
    node.transform = {
      position: readVec3(t.position ?? vec3(), "position"),
      rotation: readVec3(t.rotation ?? vec3(), "rotation"),
      scale: readVec3(t.scale ?? vec3(1, 1, 1), "scale"),
    };
    if (o.data !== undefined) {
      if (typeof o.data !== "object" || o.data === null || Array.isArray(o.data)) {
        throw new Error("Scene node data must be an object");
      }
      node.data = o.data as Record<string, unknown>;
    }
    const children = o.children ?? [];
    if (!Array.isArray(children)) throw new Error("Scene node children must be an array");
    for (const child of children) node.addChild(build(child, depth + 1));
    return node;
  };
  return build(input, 0);
}
export { mat4Identity };
