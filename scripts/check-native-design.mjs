// Regression guard: native Kotlin UI must match the Capacitor design.
// Tokens/assets/screens are read from the shipping app as the source
// of truth; the native shell must reuse them, not generic Material.
import { existsSync, readFileSync } from "node:fs";

const root = "apps/android-kotlin/app/src/main/java/com/gameverse/app";
const read = (p) => readFileSync(p, "utf8");
const cap = read("apps/android/www/index.html");
const theme = read(`${root}/ui/theme/Theme.kt`);
const common = read(`${root}/ui/components/Common.kt`);
const shell = read(`${root}/ui/GameVerseApp.kt`);
const browse = read(`${root}/ui/screens/BrowseScreens.kt`);
const detail = read(`${root}/ui/screens/DetailScreens.kt`);
const social = read(`${root}/ui/screens/SocialScreens.kt`);
const gradle = read("apps/android-kotlin/app/build.gradle.kts");
const allNative = theme + common + shell + browse + detail + social;

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) failures++;
};

// Exact Capacitor palette tokens present in both.
for (const hex of ["0b0620", "171038", "1e1450", "33256e", "7c3aed",
                   "a855f7", "f4f1ff", "a99fd6", "fbbf24"]) {
  check(`token #${hex} in capacitor`, cap.toLowerCase().includes(`#${hex}`));
  check(`token #${hex} in native theme`,
    theme.toLowerCase().includes(`0xff${hex}`));
}

// Assets are single-source from the Capacitor tree.
check("assets bundled from capacitor tree",
  gradle.includes('"../../android/www/assets"'));
for (const asset of ["logo.webp", "welcome.webp", "gv-coin.webp",
                     "boy.webp", "girl.webp",
                     "icons/home.png", "icons/compass.png",
                     "icons/controller.png", "icons/friends.png",
                     "icons/profile.png", "icons/settings.png",
                     "icons/chat.png", "icons/trophy.png",
                     "icons/bag.png", "icons/coin.png", "icons/back.webp"]) {
  check(`asset exists ${asset}`,
    existsSync(`apps/android/www/assets/${asset}`));
}
for (const ref of ['"logo.webp"', '"welcome.webp"', '"gv-coin.webp"',
                   '"boy.webp"', '"girl.webp"']) {
  check(`native references ${ref}`, allNative.includes(ref));
}

// No generic Material shell / glyph icons left.
for (const banned of ["NavigationBar", "TopAppBar", "AssistChip",
                      "⌂", "◎", "▦", "☺", "◉"]) {
  check(`no generic ${banned}`, !allNative.includes(banned));
}

// Splash -> welcome -> auth/guest flow, 4s splash like Capacitor.
check("splash 4s", shell.includes("delay(4000)"));
check("splash tagline", shell.includes("YOUR WORLD. YOUR GAMES."));
check("welcome hero", shell.includes("Welcome to\\nGameVerse"));
check("welcome get started", shell.includes('"Get Started"'));
check("welcome guest", shell.includes('"Play as guest"'));
check("bottom nav asset icons",
  ["home", "compass", "controller", "friends", "profile"]
    .every((i) => shell.includes(`"${i}"`)));
check("resource loading sheet", shell.includes('"Resource loading"'));

// Screens mirror Capacitor structure.
for (const text of ["Trending Games", "Friends Playing Now",
                    "Choose Your Character", "Search games…",
                    "My Games", "Storage Used"]) {
  check(`browse: ${text}`, browse.includes(text));
}
for (const text of ["ONE ACCOUNT · PLAYER + DEVELOPER", "Log in",
                    "Create account", "Play with Friend", "Private",
                    "Screenshots", "About game", "Settings",
                    "Security / MFA", "About GameVerse"]) {
  check(`detail: ${text}`, detail.includes(text));
}
for (const text of ["Friends", "Search friends…", "Profile",
                    "Games Played", "Inventory", "GV Economy",
                    "Transaction History", "Log out"]) {
  check(`social: ${text}`, social.includes(text));
}

// Design components: gradient pills, cards, chips, hero, characters.
for (const name of ["GvBackground", "GvButton", "GvOutlineButton",
                    "GvCard", "GvChip", "GameHero", "GameCard",
                    "CharacterCard", "GvBalancePill", "SplashRing"]) {
  check(`component ${name}`, common.includes(`fun ${name}`));
}

// Detail chips: compact sizing + length-proportional flex so
// "Simulator"/"Multiplayer" fit one line in full (screenshot bug:
// equal weights at 14sp/20dp padding ellipsized to "simu…"/"Multi…").
check("detail chips compact 12sp/4dp",
  common.includes("fontSize = 12.sp") &&
  common.includes("horizontalPadding = 4.dp"));
check("detail chips length-proportional weight",
  common.includes("chipWeight(category)"));
check("capacitor detailChips compact source",
  cap.includes(".detailChips .chip{flex:1 1 0;min-width:0;padding:8px 4px;font-size:12px"));
// Chip width proof at 360dp screen, 18dp page padding, 6dp gaps:
// available 360-36-18=306dp; weights 9/11/7/6 (Simulator,
// Multiplayer, Offline, v2.9.4) sum 33; 12sp bold ~7dp/char + 8dp
// padding must fit each allocation.
{
  const avail = 360 - 36 - 18;
  const labels = ["Simulator", "Multiplayer", "Offline", "v2.9.4"];
  const sum = labels.reduce((a, t) => a + Math.max(5, t.length), 0);
  for (const t of labels) {
    const alloc = (avail * Math.max(5, t.length)) / sum;
    check(`chip fits "${t}" (${alloc.toFixed(0)}dp)`,
      alloc >= t.length * 7 + 8);
  }
}

// Hero art: thumbnail with bundled fallback, never blank gradient
// (FarmVerse/Egg Heist publish no thumbnail_url).
check("GameHeroArt component", common.includes("fun GameHeroArt"));
check("hero fallback welcome art",
  common.includes('AssetImage("welcome.webp", game.title'));
check("remote image fallback param",
  common.includes("fallback: (@Composable () -> Unit)?"));
check("detail hero uses GameHeroArt",
  detail.includes("GameHeroArt(game, Modifier.fillMaxSize())"));
check("featured hero uses GameHeroArt",
  common.includes("GameHeroArt(game, Modifier.fillMaxSize())"));

if (failures) process.exit(1);
console.log("check-native-design: all pass");
