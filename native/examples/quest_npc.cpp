// Example: NPC + quest + shop (Tasks 055/057/059/066).
#include "gv/sdk.hpp"
using namespace gv::sdk;
extern "C" void gv_on_start() { npc_set_state(1, "talk"); npc_say(1, "Bring me 3 coins!"); quest_start("coins"); }
extern "C" void gv_on_collect(int) {
  inventory_add("coin", 1); add_score(25);
  if (inventory_count("coin") >= 3) { quest_complete("coins"); shop_open("village_shop"); }
}
extern "C" void gv_on_update(float) {}
extern "C" void gv_on_touch(int) {}
#ifdef GV_EXAMPLE_MAIN
int main() { gv_on_start(); gv_on_collect(1); gv_on_collect(2); gv_on_collect(3); return score() == 75 ? 0 : 1; }
#endif
