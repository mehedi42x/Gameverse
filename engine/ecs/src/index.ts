/** Minimal Entity-Component-System world. Components are named data bags. */
export type EntityId = number;
export type System = (world: World, dt: number) => void;

export class World {
  private nextId = 1;
  private alive = new Set<EntityId>();
  private stores = new Map<string, Map<EntityId, unknown>>();
  private systems: System[] = [];

  createEntity(): EntityId {
    const id = this.nextId++;
    this.alive.add(id);
    return id;
  }
  isAlive(id: EntityId): boolean { return this.alive.has(id); }
  get entityCount(): number { return this.alive.size; }

  destroyEntity(id: EntityId): boolean {
    if (!this.alive.delete(id)) return false;
    for (const store of this.stores.values()) store.delete(id);
    return true;
  }
  clear(): void { this.alive.clear(); this.stores.clear(); }

  addComponent<T>(id: EntityId, name: string, component: T): T {
    if (!this.alive.has(id)) throw new Error(`Entity ${id} does not exist`);
    if (!name) throw new Error("Component name is required");
    let store = this.stores.get(name);
    if (!store) { store = new Map(); this.stores.set(name, store); }
    store.set(id, component);
    return component;
  }
  getComponent<T>(id: EntityId, name: string): T | undefined {
    return this.stores.get(name)?.get(id) as T | undefined;
  }
  hasComponent(id: EntityId, name: string): boolean {
    return this.stores.get(name)?.has(id) ?? false;
  }
  removeComponent(id: EntityId, name: string): boolean {
    return this.stores.get(name)?.delete(id) ?? false;
  }
  /** Entities having every named component (all alive entities if none named). */
  query(...names: string[]): EntityId[] {
    if (names.length === 0) return [...this.alive];
    const stores = names.map((n) => this.stores.get(n));
    if (stores.some((s) => !s)) return [];
    const smallest = stores.reduce((a, b) => (a!.size <= b!.size ? a : b))!;
    return [...smallest.keys()].filter(
      (id) => this.alive.has(id) && stores.every((s) => s!.has(id)),
    );
  }
  addSystem(system: System): void { this.systems.push(system); }
  removeSystem(system: System): boolean {
    const i = this.systems.indexOf(system);
    if (i < 0) return false;
    this.systems.splice(i, 1);
    return true;
  }
  update(dt: number): void {
    if (!Number.isFinite(dt) || dt < 0) throw new Error("dt must be >= 0");
    for (const system of [...this.systems]) system(this, dt);
  }
}
