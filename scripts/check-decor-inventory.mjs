import fs from "node:fs";
const s = fs.readFileSync(new URL("../apps/android/www/index.html", import.meta.url), "utf8");
const need = [
  "farmState.decorInv[def.id]", 'kind:"decor"', "✿ Place",
  "farmDecorFrontPoint", "farmDecorPlacement", "Math.sin(yaw) * 2.4",
  "st.decorations.owned", "spot.valid", "closePopups(); closeBagGrid();",
];
for (const n of need) if (!s.includes(n)) throw new Error("missing: " + n);
// deduct only after valid front placement
const start = s.slice(s.indexOf("function farmDecorStartPlace"), s.indexOf("function farmDecorDestroy"));
if (start.includes("decorInv[kind]--")) throw new Error("deducts before place");
const place = s.slice(s.indexOf("function farmDecorPlaceHere"), s.indexOf("function farmDecorRemove"));
if (place.indexOf("!spot.valid") > place.indexOf("decorInv[kind]--"))
  throw new Error("deducts before validation");
for (const gone of ["blueprintDot","farmDecorGhost","farmPlaceBar"])
  if (s.includes(gone)) throw new Error("selection system remains: "+gone);
console.log("check-decor-inventory: OK");
