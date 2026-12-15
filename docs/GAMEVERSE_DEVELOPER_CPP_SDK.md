# GAMEVERSE_DEVELOPER_CPP_SDK

Status: IN PROGRESS (Phase 4 increment, 2026-12-15).

- `native/sdk/include/gv/sdk.hpp`: C++20 SDK ABI v1, capability enum,
  lifecycle `gv_on_start/update/collect/touch`, objects/NPC/quest/inventory/
  shop/farming/UI/multiplayer/save/economy (G Coin, server-authorized only).
  Protected Boy/Girl model/skeleton/movement/animation are not exposed.
- Examples (build+run in ctest): `native/examples/{farming,quest_npc,
  parkour_rules}.cpp`; `host_stub.cpp` is a reference/test host only.
- Studio C++20 mode: `#include "gv/sdk.hpp"`, `gv::sdk::*`, templates,
  compile/validate with line errors. Transition compiler
  (`backend/api-worker/src/clogic.ts` `compileCpp`) maps the safe C++ subset
  to the existing sandboxed bytecode — honest scope: no classes/templates/
  exceptions/STL/pointers yet; full C++20 -> restricted WASM is the target.
- External model/texture/sound assets allowed; logic only in Studio.
