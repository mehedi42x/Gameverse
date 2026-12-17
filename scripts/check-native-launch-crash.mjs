#!/usr/bin/env node
// Regression guard for the native download -> GameActivity launch crash
// (Mehedi, Samsung M12 / Mali-G52, 2026-12-17: resources download, then
// the app crashes while the game opens).
//
// Root causes proven by audit (CPU launch path itself is ASan-clean
// against the live FarmVerse package):
//  1. Hand-assembled skinned-vertex SPIR-V used decoration 9
//     (GLSLPacked, invalid in Vulkan) where ColMajor (5) was meant.
//  2. The same shader used OpFAdd on mat4 operands; SPIR-V only
//     allows OpFAdd on scalar/vector types. Strict drivers (Mali)
//     can crash in shader compilation / pipeline creation on either.
//  3. GameActivity drew the CPU fallback (lockCanvas) on DRAW_ERROR
//     while the Vulkan swapchain still owned the surface.
//  4. launchGame ran twice (AppState + GameActivity.onCreate),
//     re-parsing the package and rebuilding the mesh on the UI thread.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) failures++;
};

// --- SPIR-V modules in shaders.hpp ---
const shaders = read("apps/android-kotlin/app/src/main/cpp/shaders.hpp");
const modules = {};
for (const m of shaders.matchAll(/(k\w+Spirv)\[\] = \{([\s\S]*?)\};/g)) {
  modules[m[1]] = [...m[2].matchAll(/0x([0-9a-fA-F]+)u/g)].map((x) =>
    parseInt(x[1], 16),
  );
}
check("5 shader modules present", Object.keys(modules).length === 5);

const OP = { TypeMatrix: 24, Decorate: 71, MemberDecorate: 72, FAdd: 129, FSub: 131, FMul: 133 };
for (const [name, words] of Object.entries(modules)) {
  const matrixTypes = new Set();
  let badDecoration = false;
  let matrixArith = false;
  let colMajor = false;
  for (let i = 5; i < words.length; ) {
    const wc = words[i] >> 16;
    const op = words[i] & 0xffff;
    const ops = words.slice(i + 1, i + wc);
    if (op === OP.TypeMatrix) matrixTypes.add(ops[0]);
    if (op === OP.Decorate && [8, 9, 10].includes(ops[1])) badDecoration = true;
    if (op === OP.MemberDecorate) {
      if ([8, 9, 10].includes(ops[2])) badDecoration = true;
      if (ops[2] === 5) colMajor = true; // ColMajor
    }
    if ([OP.FAdd, OP.FSub, OP.FMul].includes(op) && matrixTypes.has(ops[0]))
      matrixArith = true;
    i += wc;
  }
  check(`${name}: no GLSLShared/GLSLPacked/CPacked decoration`, !badDecoration);
  check(`${name}: no OpFAdd/FSub/FMul on matrix type`, !matrixArith);
  if (name === "kSkinnedVertexSpirv")
    check("skinned: bones member decorated ColMajor (5)", colMajor);
}

// Generator must not reintroduce the wrong enum.
const gen = read("apps/android-kotlin/app/src/main/cpp/tools/build_shaders.py");
check("generator DEC_COL_MAJOR = 5", /DEC_COL_MAJOR = 6, 7, 5|DEC_COL_MAJOR.*= 5/.test(gen) && !/DEC_COL_MAJOR = 9/.test(gen));
check("generator skin sum is column-wise", gen.includes("skin_cols"));

// --- GameActivity fallback guard ---
const activity = read(
  "apps/android-kotlin/app/src/main/java/com/gameverse/app/game/GameActivity.kt",
);
check(
  "CPU fallback only on DRAW_UNAVAILABLE (not DRAW_ERROR)",
  activity.includes("NativeRuntime.DRAW_UNAVAILABLE ->") &&
    !activity.includes("DRAW_UNAVAILABLE, NativeRuntime.DRAW_ERROR"),
);

// --- JNI double-launch guard ---
const jni = read("apps/android-kotlin/app/src/main/cpp/jni_bridge.cpp");
check(
  "launchGame idempotent for already-loaded package",
  jni.includes("launch already loaded") && jni.includes("h.session.started()"),
);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
