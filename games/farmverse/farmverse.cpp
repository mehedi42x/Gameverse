// FarmVerse v2.5.0 - GameVerse Studio C++20 logic (safe subset).
// Source of truth for every number below: games/farmverse/scene.json
// farming block (v2.4.0 scene, unchanged) plus the shipped farm rules
// (level = 1 + xp/100, plant +2 XP, harvest +10 XP, sell +1 XP per
// crop, golden mutation x5 at 3%, diamond mutation x20 at 0.5%).
// scripts/build-farmverse-cpp.mjs re-checks this file against
// scene.json on every build, so the two cannot silently drift apart.
//
// Honest scope: this file encodes and documents the FarmVerse rules
// and reacts to platform events with small score/message feedback.
// It does NOT move coins, seeds or plots by itself: the capability
// API has no farm-economy calls, so buying/planting/harvesting/
// selling stays with the platform farm runtime + server authority,
// exactly as in v2.4.0. Helpers here are pure functions of their
// arguments and are safe to call from any event.
//
// Safe subset only: plain functions and if-chains. No pointers, no
// arrays, no branching tables, no STL, no file/network access. Only
// the gv::sdk capability API below is reachable.
//
// Crop index table (index = position in scene farming.crops):
//    0 carrot          seed 10      sell 18      grow 180    s yield 3 unlock Lv1
//    1 potato          seed 15      sell 28      grow 240    s yield 3 unlock Lv2
//    2 tomato          seed 25      sell 48      grow 300    s yield 4 unlock Lv3
//    3 wheat           seed 20      sell 42      grow 360    s yield 5 unlock Lv4
//    4 corn            seed 35      sell 70      grow 420    s yield 3 unlock Lv5
//    5 cabbage         seed 45      sell 95      grow 480    s yield 2 unlock Lv6
//    6 strawberry      seed 60      sell 140     grow 600    s yield 4 unlock Lv7
//    7 pumpkin         seed 90      sell 220     grow 720    s yield 2 unlock Lv8
//    8 sunflower       seed 110     sell 280     grow 840    s yield 3 unlock Lv9
//    9 watermelon      seed 150     sell 400     grow 960    s yield 2 unlock Lv10
//   10 pineapple       seed 400     sell 1100    grow 1800   s yield 2 unlock Lv11 premium
//   11 grape           seed 600     sell 1700    grow 2400   s yield 4 unlock Lv12 premium
//   12 mango           seed 900     sell 2600    grow 3600   s yield 3 unlock Lv13 premium
//   13 dragonfruit     seed 1400    sell 4200    grow 5400   s yield 2 unlock Lv14 premium
//   14 coffee          seed 2000    sell 6500    grow 7200   s yield 5 unlock Lv15 premium
//   15 saffron         seed 3500    sell 12000   grow 10800  s yield 2 unlock Lv16 premium
//   16 goldenapple     seed 5000    sell 18000   grow 14400  s yield 2 unlock Lv17 premium tier rare
//   17 crystalberry    seed 7000    sell 26000   grow 18000  s yield 3 unlock Lv18 premium tier rare
//   18 starfruit       seed 9000    sell 34000   grow 21600  s yield 3 unlock Lv19 premium tier rare
//   19 moonmelon       seed 12000   sell 48000   grow 28800  s yield 2 unlock Lv20 premium tier epic
//   20 dragonpepper    seed 16000   sell 65000   grow 36000  s yield 3 unlock Lv21 premium tier epic
//   21 rainbowcorn     seed 20000   sell 85000   grow 43200  s yield 3 unlock Lv22 premium tier epic
//   22 phoenixflower   seed 30000   sell 130000  grow 57600  s yield 2 unlock Lv23 premium tier legendary
//   23 emeraldgrape    seed 40000   sell 180000  grow 72000  s yield 4 unlock Lv24 premium tier legendary
//   24 royalsaffron    seed 55000   sell 250000  grow 86400  s yield 2 unlock Lv25 premium tier legendary
//   25 diamondrose     seed 80000   sell 380000  grow 129600 s yield 2 unlock Lv26 premium tier mythic
//   26 cosmicpumpkin   seed 110000  sell 550000  grow 172800 s yield 1 unlock Lv27 premium tier mythic
//   27 auroraberry     seed 150000  sell 800000  grow 259200 s yield 3 unlock Lv28 premium tier mythic
//
// Mutation codes: 0 = none, 1 = golden (x5), 2 = diamond (x20).
// Tier codes: 0 = standard/premium, 1 = rare, 2 = epic,
//             3 = legendary, 4 = mythic.
// Touch action codes for gv_on_touch(id):
//   0 none, 1 prepare plot, 2 plant, 3 water, 4 harvest,
//   5 buy seed, 6 sell crop, 7 unlock plot group,
//   8 enter seed store area, 9 enter sell store area.
// Note: the current app runtime fires gv_on_start, gv_on_update and
// gv_on_collect; gv_on_touch is defined here so the documented codes
// work unchanged if/when the runtime starts firing touch events.
#include "gv/sdk.hpp"

constexpr int STARTING_COINS = 500;
constexpr int CROP_COUNT = 28;
constexpr int LAND_COUNT = 6;
constexpr int MAX_PLAYERS = 6;
constexpr int PLOTS_PER_LAND = 100;
constexpr int OPEN_PLOTS_PER_LAND = 10;
constexpr int PLOT_GROUP_SIZE = 10;
constexpr int PLOT_GROUP_COUNT = 10;
constexpr int XP_PER_LEVEL = 100;
constexpr int XP_PLANT = 2;
constexpr int XP_HARVEST = 10;
constexpr int XP_PER_CROP_SOLD = 1;
constexpr int MUTATION_NONE = 0;
constexpr int MUTATION_GOLDEN = 1;
constexpr int MUTATION_DIAMOND = 2;
constexpr int GOLDEN_MULT = 5;
constexpr int DIAMOND_MULT = 20;
constexpr int GOLDEN_RATE_PERMILLE = 30;
constexpr int DIAMOND_RATE_PERMILLE = 5;
constexpr int ACTION_NONE = 0;
constexpr int ACTION_PREPARE = 1;
constexpr int ACTION_PLANT = 2;
constexpr int ACTION_WATER = 3;
constexpr int ACTION_HARVEST = 4;
constexpr int ACTION_BUY_SEED = 5;
constexpr int ACTION_SELL = 6;
constexpr int ACTION_UNLOCK_GROUP = 7;
constexpr int ACTION_STORE = 8;
constexpr int ACTION_MARKET = 9;

int welcomed = 0;
int update_ticks = 0;
int plants_seen = 0;
int harvests_seen = 0;
int unlocks_seen = 0;
int collected_seen = 0;

int starting_coins() { return STARTING_COINS; }
int crop_count() { return CROP_COUNT; }
int crop_is_valid(int i) {
  if (i < 0) return 0;
  if (i >= CROP_COUNT) return 0;
  return 1;
}

int crop_seed_price(int i) {
  if (i == 0) return 10; // carrot
  if (i == 1) return 15; // potato
  if (i == 2) return 25; // tomato
  if (i == 3) return 20; // wheat
  if (i == 4) return 35; // corn
  if (i == 5) return 45; // cabbage
  if (i == 6) return 60; // strawberry
  if (i == 7) return 90; // pumpkin
  if (i == 8) return 110; // sunflower
  if (i == 9) return 150; // watermelon
  if (i == 10) return 400; // pineapple
  if (i == 11) return 600; // grape
  if (i == 12) return 900; // mango
  if (i == 13) return 1400; // dragonfruit
  if (i == 14) return 2000; // coffee
  if (i == 15) return 3500; // saffron
  if (i == 16) return 5000; // goldenapple
  if (i == 17) return 7000; // crystalberry
  if (i == 18) return 9000; // starfruit
  if (i == 19) return 12000; // moonmelon
  if (i == 20) return 16000; // dragonpepper
  if (i == 21) return 20000; // rainbowcorn
  if (i == 22) return 30000; // phoenixflower
  if (i == 23) return 40000; // emeraldgrape
  if (i == 24) return 55000; // royalsaffron
  if (i == 25) return 80000; // diamondrose
  if (i == 26) return 110000; // cosmicpumpkin
  if (i == 27) return 150000; // auroraberry
  return -1;
}

int crop_sell_price(int i) {
  if (i == 0) return 18; // carrot
  if (i == 1) return 28; // potato
  if (i == 2) return 48; // tomato
  if (i == 3) return 42; // wheat
  if (i == 4) return 70; // corn
  if (i == 5) return 95; // cabbage
  if (i == 6) return 140; // strawberry
  if (i == 7) return 220; // pumpkin
  if (i == 8) return 280; // sunflower
  if (i == 9) return 400; // watermelon
  if (i == 10) return 1100; // pineapple
  if (i == 11) return 1700; // grape
  if (i == 12) return 2600; // mango
  if (i == 13) return 4200; // dragonfruit
  if (i == 14) return 6500; // coffee
  if (i == 15) return 12000; // saffron
  if (i == 16) return 18000; // goldenapple
  if (i == 17) return 26000; // crystalberry
  if (i == 18) return 34000; // starfruit
  if (i == 19) return 48000; // moonmelon
  if (i == 20) return 65000; // dragonpepper
  if (i == 21) return 85000; // rainbowcorn
  if (i == 22) return 130000; // phoenixflower
  if (i == 23) return 180000; // emeraldgrape
  if (i == 24) return 250000; // royalsaffron
  if (i == 25) return 380000; // diamondrose
  if (i == 26) return 550000; // cosmicpumpkin
  if (i == 27) return 800000; // auroraberry
  return -1;
}

int crop_growth_sec(int i) {
  if (i == 0) return 180; // carrot
  if (i == 1) return 240; // potato
  if (i == 2) return 300; // tomato
  if (i == 3) return 360; // wheat
  if (i == 4) return 420; // corn
  if (i == 5) return 480; // cabbage
  if (i == 6) return 600; // strawberry
  if (i == 7) return 720; // pumpkin
  if (i == 8) return 840; // sunflower
  if (i == 9) return 960; // watermelon
  if (i == 10) return 1800; // pineapple
  if (i == 11) return 2400; // grape
  if (i == 12) return 3600; // mango
  if (i == 13) return 5400; // dragonfruit
  if (i == 14) return 7200; // coffee
  if (i == 15) return 10800; // saffron
  if (i == 16) return 14400; // goldenapple
  if (i == 17) return 18000; // crystalberry
  if (i == 18) return 21600; // starfruit
  if (i == 19) return 28800; // moonmelon
  if (i == 20) return 36000; // dragonpepper
  if (i == 21) return 43200; // rainbowcorn
  if (i == 22) return 57600; // phoenixflower
  if (i == 23) return 72000; // emeraldgrape
  if (i == 24) return 86400; // royalsaffron
  if (i == 25) return 129600; // diamondrose
  if (i == 26) return 172800; // cosmicpumpkin
  if (i == 27) return 259200; // auroraberry
  return -1;
}

int crop_yield(int i) {
  if (i == 0) return 3; // carrot
  if (i == 1) return 3; // potato
  if (i == 2) return 4; // tomato
  if (i == 3) return 5; // wheat
  if (i == 4) return 3; // corn
  if (i == 5) return 2; // cabbage
  if (i == 6) return 4; // strawberry
  if (i == 7) return 2; // pumpkin
  if (i == 8) return 3; // sunflower
  if (i == 9) return 2; // watermelon
  if (i == 10) return 2; // pineapple
  if (i == 11) return 4; // grape
  if (i == 12) return 3; // mango
  if (i == 13) return 2; // dragonfruit
  if (i == 14) return 5; // coffee
  if (i == 15) return 2; // saffron
  if (i == 16) return 2; // goldenapple
  if (i == 17) return 3; // crystalberry
  if (i == 18) return 3; // starfruit
  if (i == 19) return 2; // moonmelon
  if (i == 20) return 3; // dragonpepper
  if (i == 21) return 3; // rainbowcorn
  if (i == 22) return 2; // phoenixflower
  if (i == 23) return 4; // emeraldgrape
  if (i == 24) return 2; // royalsaffron
  if (i == 25) return 2; // diamondrose
  if (i == 26) return 1; // cosmicpumpkin
  if (i == 27) return 3; // auroraberry
  return 0;
}

int crop_unlock_level(int i) {
  if (i == 0) return 1; // carrot
  if (i == 1) return 2; // potato
  if (i == 2) return 3; // tomato
  if (i == 3) return 4; // wheat
  if (i == 4) return 5; // corn
  if (i == 5) return 6; // cabbage
  if (i == 6) return 7; // strawberry
  if (i == 7) return 8; // pumpkin
  if (i == 8) return 9; // sunflower
  if (i == 9) return 10; // watermelon
  if (i == 10) return 11; // pineapple
  if (i == 11) return 12; // grape
  if (i == 12) return 13; // mango
  if (i == 13) return 14; // dragonfruit
  if (i == 14) return 15; // coffee
  if (i == 15) return 16; // saffron
  if (i == 16) return 17; // goldenapple
  if (i == 17) return 18; // crystalberry
  if (i == 18) return 19; // starfruit
  if (i == 19) return 20; // moonmelon
  if (i == 20) return 21; // dragonpepper
  if (i == 21) return 22; // rainbowcorn
  if (i == 22) return 23; // phoenixflower
  if (i == 23) return 24; // emeraldgrape
  if (i == 24) return 25; // royalsaffron
  if (i == 25) return 26; // diamondrose
  if (i == 26) return 27; // cosmicpumpkin
  if (i == 27) return 28; // auroraberry
  return -1;
}

int crop_is_premium(int i) {
  if (i == 0) return 0; // carrot
  if (i == 1) return 0; // potato
  if (i == 2) return 0; // tomato
  if (i == 3) return 0; // wheat
  if (i == 4) return 0; // corn
  if (i == 5) return 0; // cabbage
  if (i == 6) return 0; // strawberry
  if (i == 7) return 0; // pumpkin
  if (i == 8) return 0; // sunflower
  if (i == 9) return 0; // watermelon
  if (i == 10) return 1; // pineapple
  if (i == 11) return 1; // grape
  if (i == 12) return 1; // mango
  if (i == 13) return 1; // dragonfruit
  if (i == 14) return 1; // coffee
  if (i == 15) return 1; // saffron
  if (i == 16) return 1; // goldenapple
  if (i == 17) return 1; // crystalberry
  if (i == 18) return 1; // starfruit
  if (i == 19) return 1; // moonmelon
  if (i == 20) return 1; // dragonpepper
  if (i == 21) return 1; // rainbowcorn
  if (i == 22) return 1; // phoenixflower
  if (i == 23) return 1; // emeraldgrape
  if (i == 24) return 1; // royalsaffron
  if (i == 25) return 1; // diamondrose
  if (i == 26) return 1; // cosmicpumpkin
  if (i == 27) return 1; // auroraberry
  return 0;
}

int crop_tier(int i) {
  if (i == 0) return 0; // carrot
  if (i == 1) return 0; // potato
  if (i == 2) return 0; // tomato
  if (i == 3) return 0; // wheat
  if (i == 4) return 0; // corn
  if (i == 5) return 0; // cabbage
  if (i == 6) return 0; // strawberry
  if (i == 7) return 0; // pumpkin
  if (i == 8) return 0; // sunflower
  if (i == 9) return 0; // watermelon
  if (i == 10) return 0; // pineapple
  if (i == 11) return 0; // grape
  if (i == 12) return 0; // mango
  if (i == 13) return 0; // dragonfruit
  if (i == 14) return 0; // coffee
  if (i == 15) return 0; // saffron
  if (i == 16) return 1; // goldenapple
  if (i == 17) return 1; // crystalberry
  if (i == 18) return 1; // starfruit
  if (i == 19) return 2; // moonmelon
  if (i == 20) return 2; // dragonpepper
  if (i == 21) return 2; // rainbowcorn
  if (i == 22) return 3; // phoenixflower
  if (i == 23) return 3; // emeraldgrape
  if (i == 24) return 3; // royalsaffron
  if (i == 25) return 4; // diamondrose
  if (i == 26) return 4; // cosmicpumpkin
  if (i == 27) return 4; // auroraberry
  return 0;
}

// Level rule shipped in the farm runtime: 1 + floor(xp / 100).
int level_from_xp(int xp) {
  if (xp <= 0) return 1;
  return 1 + (xp - xp % XP_PER_LEVEL) / XP_PER_LEVEL;
}
int xp_into_level(int xp) {
  if (xp <= 0) return 0;
  return xp % XP_PER_LEVEL;
}
int xp_to_next_level(int xp) { return XP_PER_LEVEL - xp_into_level(xp); }
int crop_unlocked_for_xp(int i, int xp) {
  if (crop_is_valid(i) == 0) return 0;
  if (level_from_xp(xp) >= crop_unlock_level(i)) return 1;
  return 0;
}
int crop_can_buy(int i, int xp, int coins) {
  if (crop_unlocked_for_xp(i, xp) == 0) return 0;
  if (coins >= crop_seed_price(i)) return 1;
  return 0;
}

int mutation_mult(int mutation) {
  if (mutation == MUTATION_GOLDEN) return GOLDEN_MULT;
  if (mutation == MUTATION_DIAMOND) return DIAMOND_MULT;
  return 1;
}
int mutation_rate_permille(int mutation) {
  if (mutation == MUTATION_GOLDEN) return GOLDEN_RATE_PERMILLE;
  if (mutation == MUTATION_DIAMOND) return DIAMOND_RATE_PERMILLE;
  return 0;
}
// Roll is 0..999 at planting: below 5 diamond, below 35 golden,
// otherwise none. That is diamond 0.5% and golden a further 3%.
int mutation_from_roll(int roll_permille) {
  if (roll_permille < DIAMOND_RATE_PERMILLE) return MUTATION_DIAMOND;
  if (roll_permille < DIAMOND_RATE_PERMILLE + GOLDEN_RATE_PERMILLE)
    return MUTATION_GOLDEN;
  return MUTATION_NONE;
}

// Plot groups per land: unlock 10 plots on ONE side of the small
// road at a time (two adjacent lines, 5+5 same side, never across
// the road). Line pairs (0,1)..(8,9), south side before north:
// group = pair*2 + (south ? 0 : 1). Starter line 0 both sides is
// open, so groups 0/1 each start half open (migration-safe).
// Returns -1 for a group outside 0..9.
int plot_group_price(int group) {
  if (group == 0) return 0;
  if (group == 1) return 1500;
  if (group == 2) return 5000;
  if (group == 3) return 12000;
  if (group == 4) return 25000;
  if (group == 5) return 40000;
  if (group == 6) return 65000;
  if (group == 7) return 100000;
  if (group == 8) return 150000;
  if (group == 9) return 220000;
  return -1;
}
int plot_group_of(int plot_index) {
  if (plot_index < 0) return -1;
  if (plot_index >= PLOTS_PER_LAND) return -1;
  // localId order: line by line, north 5 then south 5 per line.
  int line = plot_index / 10;
  int within = plot_index % 10;
  int side = within < 5 ? 1 : 0; // north=1, south=0 (south first)
  return (line / 2) * 2 + side;
}
int plot_open_by_default(int plot_index) {
  if (plot_index < 0) return 0;
  if (plot_index < OPEN_PLOTS_PER_LAND) return 1;
  return 0;
}
int plot_unlock_price(int plot_index) {
  return plot_group_price(plot_group_of(plot_index));
}

// Growth model shipped in the farm runtime: unwatered (dry) time
// counts half, watered (wet) time counts full, so never watering
// takes 2x growthSec and watering at once takes 1x. Progress is
// returned in permille, 0..1000, clamped.
int growth_progress_permille(int i, int dry_sec, int wet_sec) {
  int total = crop_growth_sec(i);
  int twice_effective = 0;
  int progress = 0;
  if (total <= 0) return 0;
  if (dry_sec > 0) twice_effective = twice_effective + dry_sec;
  if (wet_sec > 0) twice_effective = twice_effective + 2 * wet_sec;
  progress = twice_effective * 1000 / (2 * total);
  if (progress < 0) return 0;
  if (progress > 1000) return 1000;
  return progress;
}
// Stage 0 sprout .. 3 growing, 4 ready (same split as the runtime).
int growth_stage_from_permille(int progress_permille) {
  if (progress_permille >= 1000) return 4;
  if (progress_permille <= 0) return 0;
  return (progress_permille - progress_permille % 250) / 250;
}
int growth_stage(int i, int dry_sec, int wet_sec) {
  return growth_stage_from_permille(
    growth_progress_permille(i, dry_sec, wet_sec));
}
int growth_is_ready(int i, int dry_sec, int wet_sec) {
  if (growth_progress_permille(i, dry_sec, wet_sec) >= 1000) return 1;
  return 0;
}
// Exact seconds left at the current watering state (the runtime
// rounds this up for display): watered counts full speed, dry
// counts half speed.
float growth_remaining_sec(int i, int dry_sec, int wet_sec, int watered) {
  float total = crop_growth_sec(i);
  float effective = 0.0;
  float left = 0.0;
  if (total <= 0.0) return 0.0;
  if (dry_sec > 0) effective = effective + dry_sec * 0.5;
  if (wet_sec > 0) effective = effective + wet_sec;
  left = total - effective;
  if (left <= 0.0) return 0.0;
  if (watered != 0) return left;
  return left * 2.0;
}

int crop_harvest_value(int i, int mutation) {
  if (crop_is_valid(i) == 0) return 0;
  return crop_yield(i) * crop_sell_price(i) * mutation_mult(mutation);
}
int crop_profit_per_harvest(int i, int mutation) {
  if (crop_is_valid(i) == 0) return 0;
  return crop_harvest_value(i, mutation) - crop_seed_price(i);
}
int sell_value(int i, int count, int mutation) {
  if (crop_is_valid(i) == 0) return 0;
  if (count <= 0) return 0;
  return count * crop_sell_price(i) * mutation_mult(mutation);
}
int xp_for_action(int action) {
  if (action == ACTION_PLANT) return XP_PLANT;
  if (action == ACTION_HARVEST) return XP_HARVEST;
  if (action == ACTION_SELL) return XP_PER_CROP_SOLD;
  return 0;
}

extern "C" void gv_on_start() {
  if (welcomed != 0) return;
  welcomed = 1;
  gv::sdk::message("Welcome to FarmVerse! You start with 500 Farm Coins and 10 open plots. Buy seeds at the STORE, sell crops at the SELL STORE.");
}

// Per-frame event: near-zero cost by design. One counter increment
// and an early return; no API calls, no messages, no score changes,
// however often the runtime fires it. The counter resets roughly
// every 600 frames so it can never grow without bound.
extern "C" void gv_on_update(float dt) {
  update_ticks = update_ticks + 1;
  if (update_ticks < 600) return;
  update_ticks = 0;
}

// Touch/interact codes are documented at the top of this file.
// Feedback is deliberately small score only (plant +1, harvest +5,
// sell +2, unlock +10); the farm economy itself is platform-run.
extern "C" void gv_on_touch(int id) {
  if (id == ACTION_PLANT) {
    plants_seen = plants_seen + 1;
    gv::sdk::add_score(1);
    return;
  }
  if (id == ACTION_HARVEST) {
    harvests_seen = harvests_seen + 1;
    gv::sdk::add_score(5);
    return;
  }
  if (id == ACTION_SELL) {
    gv::sdk::add_score(2);
    return;
  }
  if (id == ACTION_UNLOCK_GROUP) {
    unlocks_seen = unlocks_seen + 1;
    gv::sdk::add_score(10);
    if (unlocks_seen == 1)
      gv::sdk::message("Plot group unlocked - 12 more plots on your land!");
    return;
  }
  if (id == ACTION_STORE) {
    gv::sdk::message("STORE: buy seeds here. Higher level unlocks better crops.");
    return;
  }
  if (id == ACTION_MARKET) {
    gv::sdk::message("SELL STORE: sell harvested crops here for Farm Coins.");
    return;
  }
}

// Generic collect event (id = running collected count from the
// runtime). Small score only, one milestone message, no spam.
extern "C" void gv_on_collect(int id) {
  collected_seen = collected_seen + 1;
  gv::sdk::add_score(1);
  if (collected_seen == 25)
    gv::sdk::message("25 collected - keep farming!");
}
