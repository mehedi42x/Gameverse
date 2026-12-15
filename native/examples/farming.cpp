// Example: farming loop with the C++20 SDK (Task 060/066).
#include "gv/sdk.hpp"
using namespace gv::sdk;
static int harvested = 0;
extern "C" void gv_on_start() { message("Plant, water, harvest!"); quest_start("first_harvest"); }
extern "C" void gv_on_touch(int plot_id) {
  if (farm_harvest(plot_id) == Result::Ok) {
    inventory_add("wheat", 1); add_score(10);
    if (++harvested >= 5) { quest_complete("first_harvest"); win(); }
  }
}
extern "C" void gv_on_update(float) {}
extern "C" void gv_on_collect(int) {}
#ifdef GV_EXAMPLE_MAIN
int main() { gv_on_start(); for (int i = 0; i < 5; i++) gv_on_touch(i); return score() == 50 ? 0 : 1; }
#endif
