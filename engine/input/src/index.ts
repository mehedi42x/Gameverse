/**
 * Input abstraction: pure state logic with an injectable event source, so it
 * is testable without a browser and reusable from website/Android shells.
 */
export interface MovementIntent {
  /** Strafe axis, -1 (left) .. 1 (right). */
  moveX: number;
  /** Forward axis, -1 (back) .. 1 (forward). */
  moveZ: number;
  jump: boolean; run: boolean; crouch: boolean;
}
export const neutralIntent = (): MovementIntent =>
  ({ moveX: 0, moveZ: 0, jump: false, run: false, crouch: false });

export interface KeyEventLike { code: string; repeat?: boolean }
export interface PointerEventLike { movementX?: number; movementY?: number; button?: number }
export interface InputEventSource {
  addEventListener(type: string, fn: (e: never) => void): void;
  removeEventListener(type: string, fn: (e: never) => void): void;
}

const FORWARD = ["KeyW", "ArrowUp"];
const BACK = ["KeyS", "ArrowDown"];
const LEFT = ["KeyA", "ArrowLeft"];
const RIGHT = ["KeyD", "ArrowRight"];

export class InputState {
  private keys = new Set<string>();
  private pressed = new Set<string>();
  pointerDeltaX = 0;
  pointerDeltaY = 0;
  pointerButtons = new Set<number>();
  /** Touch joystick axes in [-1, 1]; combined with keyboard axes. */
  joystickX = 0;
  joystickZ = 0;
  private detachFns: Array<() => void> = [];

  keyDown(code: string, repeat = false): void {
    if (!this.keys.has(code) && !repeat) this.pressed.add(code);
    this.keys.add(code);
  }
  keyUp(code: string): void { this.keys.delete(code); }
  isDown(...codes: string[]): boolean { return codes.some((c) => this.keys.has(c)); }
  wasPressed(code: string): boolean { return this.pressed.has(code); }
  pointerMove(dx: number, dy: number): void {
    if (Number.isFinite(dx)) this.pointerDeltaX += dx;
    if (Number.isFinite(dy)) this.pointerDeltaY += dy;
  }
  pointerButton(button: number, down: boolean): void {
    if (down) this.pointerButtons.add(button); else this.pointerButtons.delete(button);
  }
  setJoystick(x: number, z: number): void {
    const v = clampJoystick(x, z);
    this.joystickX = v.x; this.joystickZ = v.z;
  }
  intent(): MovementIntent {
    let moveX = (this.isDown(...RIGHT) ? 1 : 0) - (this.isDown(...LEFT) ? 1 : 0) + this.joystickX;
    let moveZ = (this.isDown(...FORWARD) ? 1 : 0) - (this.isDown(...BACK) ? 1 : 0) + this.joystickZ;
    const len = Math.hypot(moveX, moveZ);
    if (len > 1) { moveX /= len; moveZ /= len; }
    return {
      moveX, moveZ,
      jump: this.isDown("Space"),
      run: this.isDown("ShiftLeft", "ShiftRight"),
      crouch: this.isDown("ControlLeft", "ControlRight", "KeyC"),
    };
  }
  /** Call once per frame after reading intents/edges. */
  endFrame(): void {
    this.pressed.clear();
    this.pointerDeltaX = 0;
    this.pointerDeltaY = 0;
  }
  clear(): void {
    this.keys.clear(); this.pressed.clear(); this.pointerButtons.clear();
    this.joystickX = 0; this.joystickZ = 0; this.endFrame();
  }
  /** Attach to a DOM-like event source (window/element). Returns detach fn. */
  attach(source: InputEventSource): () => void {
    const onKeyDown = (e: KeyEventLike) => this.keyDown(e.code, e.repeat);
    const onKeyUp = (e: KeyEventLike) => this.keyUp(e.code);
    const onMove = (e: PointerEventLike) => this.pointerMove(e.movementX ?? 0, e.movementY ?? 0);
    const onDown = (e: PointerEventLike) => this.pointerButton(e.button ?? 0, true);
    const onUp = (e: PointerEventLike) => this.pointerButton(e.button ?? 0, false);
    const onBlur = () => this.clear();
    const pairs: Array<[string, (e: never) => void]> = [
      ["keydown", onKeyDown as (e: never) => void],
      ["keyup", onKeyUp as (e: never) => void],
      ["pointermove", onMove as (e: never) => void],
      ["pointerdown", onDown as (e: never) => void],
      ["pointerup", onUp as (e: never) => void],
      ["blur", onBlur as (e: never) => void],
    ];
    for (const [type, fn] of pairs) source.addEventListener(type, fn);
    const detach = () => { for (const [type, fn] of pairs) source.removeEventListener(type, fn); };
    this.detachFns.push(detach);
    return detach;
  }
  detachAll(): void { for (const d of this.detachFns.splice(0)) d(); }
}

/** Clamp a joystick vector to the unit circle, applying a deadzone. */
export function clampJoystick(x: number, z: number, deadzone = 0.12): { x: number; z: number; magnitude: number } {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return { x: 0, z: 0, magnitude: 0 };
  const len = Math.hypot(x, z);
  if (len < deadzone) return { x: 0, z: 0, magnitude: 0 };
  const scaled = Math.min(len, 1);
  const f = scaled / len;
  // Rescale so movement starts smoothly just outside the deadzone.
  const magnitude = (scaled - deadzone) / (1 - deadzone);
  return { x: x * f, z: z * f, magnitude: Math.max(0, magnitude) };
}
/** Joystick vector from a touch offset in pixels (screen Y down = backward). */
export function joystickFromOffset(dxPx: number, dyPx: number, radiusPx: number): { x: number; z: number; magnitude: number } {
  if (!(radiusPx > 0)) return { x: 0, z: 0, magnitude: 0 };
  return clampJoystick(dxPx / radiusPx, -dyPx / radiusPx);
}
