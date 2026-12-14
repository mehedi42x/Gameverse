/**
 * WebGL2 renderer: compiles shaders, uploads a unit-cube mesh, draws boxes
 * (scene nodes with data.box) with simple lambert lighting. Compact but real;
 * textures, materials, skeletal meshes and WebGPU are pending (see README).
 */
import { vec3, mat4Compose, mat4Multiply } from "../../core/src/index.ts";
import type { Mat4, Vec3 } from "../../core/src/index.ts";
import type { PerspectiveCamera } from "../../camera/src/index.ts";
import type { SceneNode } from "../../scene/src/index.ts";

export interface BoxDraw {
  position: Vec3;
  size: Vec3;
  rotationY?: number;
  color: [number, number, number];
}

const VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
uniform mat4 uMvp;
uniform mat4 uModel;
out vec3 vNormal;
void main() {
  vNormal = mat3(uModel) * aNormal;
  gl_Position = uMvp * vec4(aPos, 1.0);
}`;
const FRAG = `#version 300 es
precision mediump float;
in vec3 vNormal;
uniform vec3 uColor;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 lightDir = normalize(vec3(0.5, 0.8, 0.3));
  float diffuse = max(dot(n, lightDir), 0.0);
  fragColor = vec4(uColor * (0.35 + 0.65 * diffuse), 1.0);
}`;

// Unit cube centered at origin: 24 vertices (pos+normal), 36 indices.
function cubeGeometry(): { vertices: Float32Array; indices: Uint16Array } {
  const faces: Array<{ n: Vec3; corners: Vec3[] }> = [
    { n: vec3(0,0,1),  corners: [vec3(-.5,-.5,.5), vec3(.5,-.5,.5), vec3(.5,.5,.5), vec3(-.5,.5,.5)] },
    { n: vec3(0,0,-1), corners: [vec3(.5,-.5,-.5), vec3(-.5,-.5,-.5), vec3(-.5,.5,-.5), vec3(.5,.5,-.5)] },
    { n: vec3(1,0,0),  corners: [vec3(.5,-.5,.5), vec3(.5,-.5,-.5), vec3(.5,.5,-.5), vec3(.5,.5,.5)] },
    { n: vec3(-1,0,0), corners: [vec3(-.5,-.5,-.5), vec3(-.5,-.5,.5), vec3(-.5,.5,.5), vec3(-.5,.5,-.5)] },
    { n: vec3(0,1,0),  corners: [vec3(-.5,.5,.5), vec3(.5,.5,.5), vec3(.5,.5,-.5), vec3(-.5,.5,-.5)] },
    { n: vec3(0,-1,0), corners: [vec3(-.5,-.5,-.5), vec3(.5,-.5,-.5), vec3(.5,-.5,.5), vec3(-.5,-.5,.5)] },
  ];
  const verts: number[] = [];
  const idx: number[] = [];
  faces.forEach((face, i) => {
    for (const c of face.corners) verts.push(c.x, c.y, c.z, face.n.x, face.n.y, face.n.z);
    const b = i * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return { vertices: new Float32Array(verts), indices: new Uint16Array(idx) };
}

/** Collect drawable boxes from a scene graph (nodes with data.box). */
export function collectSceneBoxes(root: SceneNode): BoxDraw[] {
  const boxes: BoxDraw[] = [];
  root.traverse((node) => {
    const raw = node.data.box as { size?: Vec3; color?: [number, number, number] } | undefined;
    if (!raw || !raw.size) return;
    boxes.push({
      position: node.worldPosition(),
      size: raw.size,
      rotationY: node.transform.rotation.y,
      color: raw.color ?? [0.8, 0.8, 0.8],
    });
  });
  return boxes;
}

export class WebGL2Renderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private indexCount: number;
  private uMvp: WebGLUniformLocation | null;
  private uModel: WebGLUniformLocation | null;
  private uColor: WebGLUniformLocation | null;
  clearColor: [number, number, number] = [0.08, 0.1, 0.16];

  static isSupported(canvas: HTMLCanvasElement): boolean {
    try { return canvas.getContext("webgl2") !== null; } catch { return false; }
  }
  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2");
    if (!gl) throw new Error("WebGL2 is not available on this device/browser");
    this.gl = gl;
    this.program = this.createProgram(VERT, FRAG);
    const { vertices, indices } = cubeGeometry();
    this.indexCount = indices.length;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("Failed to create vertex array");
    this.vao = vao;
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    const ebo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    this.uMvp = gl.getUniformLocation(this.program, "uMvp");
    this.uModel = gl.getUniformLocation(this.program, "uModel");
    this.uColor = gl.getUniformLocation(this.program, "uColor");
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }
  private compile(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Failed to create shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile failed: ${log}`);
    }
    return shader;
  }
  private createProgram(vert: string, frag: string): WebGLProgram {
    const gl = this.gl;
    const program = gl.createProgram();
    if (!program) throw new Error("Failed to create program");
    gl.attachShader(program, this.compile(gl.VERTEX_SHADER, vert));
    gl.attachShader(program, this.compile(gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
  }
  resize(width: number, height: number): void {
    this.gl.canvas.width = Math.max(1, Math.floor(width));
    this.gl.canvas.height = Math.max(1, Math.floor(height));
    this.gl.viewport(0, 0, this.gl.canvas.width, this.gl.canvas.height);
  }
  render(camera: PerspectiveCamera, boxes: readonly BoxDraw[]): void {
    const gl = this.gl;
    camera.aspect = gl.canvas.width / Math.max(1, gl.canvas.height);
    const viewProj: Mat4 = camera.viewProjectionMatrix();
    gl.clearColor(this.clearColor[0], this.clearColor[1], this.clearColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    for (const box of boxes) {
      const model = mat4Compose(
        box.position, vec3(0, box.rotationY ?? 0, 0), box.size,
      );
      gl.uniformMatrix4fv(this.uModel, false, model);
      gl.uniformMatrix4fv(this.uMvp, false, mat4Multiply(viewProj, model));
      gl.uniform3fv(this.uColor, box.color);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  }
  renderScene(camera: PerspectiveCamera, root: SceneNode): void {
    this.render(camera, collectSceneBoxes(root));
  }
  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
  }
}
