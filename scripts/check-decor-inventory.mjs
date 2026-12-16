import fs from "node:fs";
const s = fs.readFileSync(new URL("../apps/android/www/index.html", import.meta.url), "utf8");
const need = [
  "farmState.decorInv[def.id]", 'kind:"decor"', "✿ Place",
  "farmDecorGhost", "drawFarmDecorGhost", "#22d3ee", "#ef4444",
  "farmPlaceRotate", "st.decorations.owned", "bag-e ferot",
  "ghost.valid", "closeBagGrid();\n  farmUpdatePrompt();",
];
for (const n of need) if (!s.includes(n)) throw new Error("missing: " + n);
// deduct only on place, not on start/cancel
const start = s.slice(s.indexOf("function farmDecorStartPlace"), s.indexOf("function farmDecorPlaceHere"));
if (start.includes("decorInv[kind]--")) throw new Error("deducts before place");
console.log("check-decor-inventory: OK");
