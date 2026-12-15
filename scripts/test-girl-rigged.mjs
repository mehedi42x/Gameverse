// Headless test: parse girl-rigged.gvchar + run runtime pose blending
// extracted from index.html (no browser/WebGL needed for pose math).
import fs from "node:fs";
import assert from "node:assert";

const html = fs.readFileSync(new URL("../apps/android/www/index.html", import.meta.url), "utf8");
const start = html.indexOf("var girlRig =");
const end = html.indexOf("function drawCharacter(remote){");
assert(start > 0 && end > start, "girl runtime block present");
const block = html.slice(start, end);
assert(block.includes("boneMat") && block.includes("cpuSkin") && block.includes("girl-rigged.bin"), "GPU+CPU skinning fallback");
assert(html.includes("drawGirlRigged(mvp"), "rigged draw wired");
assert(html.includes("queueGirlRigged("), "queue wired");

const buf = fs.readFileSync(new URL("../apps/android/www/assets/girl-rigged.gvchar", import.meta.url));
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const hl = new DataView(ab).getUint32(8, true);
const head = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 12, hl)));
assert.equal(head.joints, 71);
assert.equal(head.tris, 18541);
for (const clip of ["idle", "walk", "run", "sit", "prone", "crawl"])
  assert(head.clips[clip]?.frames > 10, clip + " clip");
assert(head.names.includes("L_Index3") && head.names.includes("R_Pinky3"), "finger joints kept");
const tex = fs.statSync(new URL("../apps/android/www/assets/girl-rigged.webp", import.meta.url));
assert(tex.size > 50000 && tex.size < 400000, "texture size sane: " + tex.size);

// Eval pose code with stubs; loadGirlRig/fetch not exercised.
const fn = new Function("gl", "ctxLost", "window", block + `
  return { girlRig, queueGirlRigged, girlClipPose };`);
const { girlRig, queueGirlRigged } = fn(null, false, {XMLHttpRequest:function(){this.open=function(){};this.send=function(){this.onerror&&this.onerror();};}});
function sec(name, Type) {
  const s = head.sections[name];
  return new Type(ab, s[0], s[1] / Type.BYTES_PER_ELEMENT);
}
girlRig.data = { head, pos: sec("pos", Float32Array), nrm: sec("nrm", Int8Array),
  uv: sec("uv", Uint16Array), joints: sec("joints", Uint8Array),
  weights: sec("weights", Uint8Array), idx: sec("idx", Uint16Array),
  ibm: sec("ibm", Float32Array), clips: {} };
for (const k of Object.keys(head.clips)) girlRig.data.clips[k] = sec("clip_" + k, Int16Array);
girlRig.state = "ready"; girlRig.img = {};

const cases = [
  ["idle", 0, true, 0, 0], ["walk", 4.2, true, 0, 0], ["run", 6, true, 0, 0],
  ["jump", 4.2, false, 0, 0], ["sit", 0, true, 1, 0], ["sit-move", 1.7, true, 1, 0],
  ["lie", 0, true, 0, 1], ["crawl", 1.15, true, 0, 1],
  ["blend-sit", 2, true, 0.5, 0], ["blend-lie", 1, true, 0, 0.5],
];
for (const [name, speed, grounded, sitT, lieT] of cases) {
  for (const t of [0, 0.37, 1.9, 7.3]) {
    const q = queueGirlRigged(10, 2, -5, 1.1, speed, grounded, t, sitT, lieT);
    assert(q.bones.length === 71 * 16, name + " bones");
    assert([...q.bones].every(Number.isFinite), name + " bones finite t=" + t);
    assert([...q.model].every(Number.isFinite), name + " model finite");
    assert(q.hand.every(Number.isFinite), name + " hand finite");
    // hand should stay within ~3m of player origin
    const d = Math.hypot(q.hand[0] - 10, q.hand[1] - 2, q.hand[2] + 5);
    assert(d < 3.2, name + " hand near player d=" + d.toFixed(2));
  }
  girlRig.queue.length = 0;
  console.log(name, "OK");
}
console.log("girl-rigged: all pose cases finite, tris", head.tris,
            "asset", buf.length, "texture", tex.size);
