/**
 * Protected GameVerse character system: exactly two default characters
 * (Boy / Girl), platform-controlled movement. Definitions are frozen —
 * developers get a read-only view and permitted operations only; speeds,
 * capsule and rig parameters cannot be changed through this API.
 *
 * NOTE: Boy/Girl 3D models, skeletons/rigs and animation clips do not exist
 * yet (see README). This module is the controller + protected definitions.
 */
import { PLATFORM, isCharacterType } from "../../../packages/shared-types/src/index.ts";
import type { CharacterType } from "../../../packages/shared-types/src/index.ts";
import { vec3, lengthXZ } from "../../core/src/index.ts";
import type { Vec3 } from "../../core/src/index.ts";
import { stepBody } from "../../physics/src/index.ts";
import type { Aabb, PhysicsBody } from "../../physics/src/index.ts";
import type { MovementIntent } from "../../input/src/index.ts";

export type { CharacterType };

export interface CharacterDefinition {
  readonly type: CharacterType;
  readonly displayName: string;
  readonly capsuleRadius: number;
  readonly capsuleHeight: number;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  readonly crouchSpeed: number;
  readonly jumpSpeed: number;
  readonly eyeHeight: number;
}

function define(def: CharacterDefinition): Readonly<CharacterDefinition> {
  return Object.freeze({ ...def });
}
export const CHARACTER_DEFINITIONS: Readonly<Record<CharacterType, Readonly<CharacterDefinition>>> =
  Object.freeze({
    boy: define({
      type: "boy", displayName: "Boy", capsuleRadius: 0.35, capsuleHeight: 1.7,
      walkSpeed: PLATFORM.maxWalkSpeed, runSpeed: PLATFORM.maxRunSpeed,
      crouchSpeed: 2.5, jumpSpeed: 8, eyeHeight: 1.55,
    }),
    girl: define({
      type: "girl", displayName: "Girl", capsuleRadius: 0.33, capsuleHeight: 1.65,
      walkSpeed: PLATFORM.maxWalkSpeed, runSpeed: PLATFORM.maxRunSpeed,
      crouchSpeed: 2.5, jumpSpeed: 8, eyeHeight: 1.5,
    }),
  });

export function getCharacterDefinition(type: CharacterType): Readonly<CharacterDefinition> {
  if (!isCharacterType(type)) throw new Error(`Unknown character type: ${String(type)}`);
  return CHARACTER_DEFINITIONS[type];
}

export class CharacterController {
  readonly definition: Readonly<CharacterDefinition>;
  private body: PhysicsBody;
  /** Facing direction, radians around Y (0 = facing -Z). */
  yaw = 0;
  crouching = false;
  dead = false;
  constructor(type: CharacterType, spawn: Vec3 = vec3()) {
    this.definition = getCharacterDefinition(type);
    this.body = {
      position: { ...spawn }, velocity: vec3(),
      radius: this.definition.capsuleRadius,
      height: this.definition.capsuleHeight, grounded: false,
    };
  }
  get type(): CharacterType { return this.definition.type; }
  get position(): Vec3 { return { ...this.body.position }; }
  get velocity(): Vec3 { return { ...this.body.velocity }; }
  get grounded(): boolean { return this.body.grounded; }
  get horizontalSpeed(): number { return lengthXZ(this.body.velocity); }

  /**
   * Advance one fixed step. `cameraYaw` orients movement input relative to
   * the camera. Speeds always come from the frozen platform definition.
   */
  update(dt: number, intent: MovementIntent, colliders: readonly Aabb[] = [], cameraYaw = 0): void {
    if (this.dead) {
      this.body.velocity.x = 0; this.body.velocity.z = 0;
      stepBody(this.body, dt, colliders);
      return;
    }
    this.crouching = intent.crouch && this.body.grounded;
    const speed = this.crouching ? this.definition.crouchSpeed
      : intent.run ? this.definition.runSpeed : this.definition.walkSpeed;
    // Rotate input axes by camera yaw into world space.
    const sin = Math.sin(cameraYaw), cos = Math.cos(cameraYaw);
    const worldX = intent.moveX * cos - intent.moveZ * sin;
    const worldZ = -intent.moveX * sin - intent.moveZ * cos;
    const mag = Math.min(1, Math.hypot(intent.moveX, intent.moveZ));
    this.body.velocity.x = worldX * speed;
    this.body.velocity.z = worldZ * speed;
    if (mag > 0.01) this.yaw = Math.atan2(-worldX, -worldZ);
    if (intent.jump && this.body.grounded && !this.crouching) {
      this.body.velocity.y = this.definition.jumpSpeed;
      this.body.grounded = false;
    }
    stepBody(this.body, dt, colliders);
  }
  kill(): void { this.dead = true; }
  respawn(spawn: Vec3): void {
    this.dead = false;
    this.body.position = { ...spawn };
    this.body.velocity = vec3();
    this.body.grounded = false;
  }
  /** Teleport is a platform operation (spawn/respawn), not a developer API. */
  platformTeleport(to: Vec3): void {
    this.body.position = { ...to };
    this.body.velocity = vec3();
  }
}
