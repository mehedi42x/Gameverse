// Regression guard: login -> home crash (2026-12-17).
// Root cause: HomeScreen LazyColumn used the raw game id as the item
// key in BOTH "Continue playing" (installedGames) and "Popular games"
// (games). After sign-in, refreshInstalled() populates installedGames;
// any installed game that is also popular produced a duplicate key in
// one LazyColumn, which Compose rejects with IllegalArgumentException
// ("Key ... was already used") -> crash right after login.
// Fix: section-prefixed keys, same pattern SocialScreens already used.
import { readFileSync } from "node:fs";

const browse = readFileSync(
  "apps/android-kotlin/app/src/main/java/com/gameverse/app/ui/screens/BrowseScreens.kt",
  "utf8",
);
const tokenStore = readFileSync(
  "apps/android-kotlin/app/src/main/java/com/gameverse/app/data/auth/TokenStore.kt",
  "utf8",
);

let failures = 0;
const check = (name, ok) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) failures++;
};

// No raw-id keys left in BrowseScreens.
check("no raw gameId key", !browse.includes("key = { it.gameId }"));
check("no raw id key", !browse.includes("key = { it.id }"));
check("installed keys prefixed", browse.includes('"installed-${it.gameId}"'));
check("popular keys prefixed", browse.includes('"popular-${it.id}"'));

// Simulate the exact collision: installed FarmVerse + popular FarmVerse.
const gameId = "28b045a0-32a7-45d1-856f-6d959508b326";
const oldKeys = [gameId, gameId];
check("old keys collided (proof)", new Set(oldKeys).size !== oldKeys.length);
const newKeys = [`installed-${gameId}`, `popular-${gameId}`];
check("new keys unique", new Set(newKeys).size === newKeys.length);

// Secondary hardening: Keystore save failure must not crash sign-in.
check("token save fail-soft", tokenStore.includes("saveEncrypted(token)") &&
  tokenStore.includes("catch (e: Exception)"));

if (failures) process.exit(1);
console.log("check-native-login-crash: all pass");
