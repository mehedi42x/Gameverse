# FarmVerse

**v2.6.0 — ANR/seed/plot fixes + 10-line layout:** 100 plots/land in
10 lines (5+5 across the small road), unlock one line of 10 at a time
from the gate side (free, 1500, 5000, 12000, 25000, 40000, 65000,
100000, 150000, 220000); house sideways, door facing the small road;
chunked geometry builds (ANR fix); level/XP sync so seeds unlock on
level up; plot-buy balance/order fixes. See docs/FARMVERSE_V260_FIXES.md.

**v2.5.0 — Studio C++20 logic:** `farmverse.cpp` (`#include
"gv/sdk.hpp"`, `gv::sdk::` capability API, `extern "C"` events)
encodes the exact farming rules from `scene.json`: all 28 crops
(seed/sell/growth/yield/unlock/premium/tier by index), level =
1 + XP/100 (plant +2, harvest +10, sell +1/crop), golden ×5 (3%) /
diamond ×20 (0.5%) mutations, plot-group prices
0/1500/5000/12000/25000, 500 starting Farm Coins, and the
dry-half-speed/wet-full-speed growth progress + stage model.
`gv_on_start` shows one welcome message, `gv_on_update` is
near-zero cost (counter + early return, no API calls),
`gv_on_touch` uses documented action codes (1 prepare, 2 plant,
3 water, 4 harvest, 5 buy seed, 6 sell, 7 unlock group, 8 store,
9 market) with small score feedback, `gv_on_collect` adds +1.
Honest scope: the capability API has no farm-economy calls, so the
C++ documents/encodes the rules and reacts to events; coins, seeds
and plots still run on the platform farm runtime + server
authority, and the scene/economy are unchanged from v2.4.0. The
current app runtime fires start/update/collect; touch codes are
defined ready for when it fires touch. Build + verify + publish
payload (`package-v2.5.0.json` = `{version, scene, clogic:
{language: "cpp", source}, manifest}` for the deploy API, which
compiles and embeds the logic itself):

```sh
node scripts/build-farmverse-cpp.mjs
```

**Multiplayer 3D farming (v2.4.0 scene, unchanged in v2.5.0):** 6-player lobbies — 20 online
players split into lobbies of 6/6/6/2, and when players leave, the
lobby is refilled from a smaller lobby (you move with your land).
One long central road, **3 lands on each side**, each land enclosed
by a **vine-covered wooden fence** with a gate to the road and a
**small house**, your name written on the board in front of your
land, **60 small plots per land split both sides of a thin
middle path** (24 + 24; first **12 open**, then groups of 12 unlock
together for Farm Coins), big and small trees around
the map, square open-front **STORE** + **SELL STORE** rooms at the far end
of the road (high awning, interior visible, solid counter/walls —
you cannot walk inside), proximity
voice with your lobby only.

Buy seeds with **Farm Coins**, plant **28 crops** (premium +
rare/epic/legendary/mythic tiers, golden ×5 / diamond ×20
mutations), harvest, sell, level up. Open-ended: no timer, no
health bar. Starting balance: **500 Farm Coins** (game-local
currency, not GV Coin).

Controls are platform-controlled (Boy/Girl): joystick, drag camera,
jump, chat/mic/settings buttons, equip slots. Farming is only on
your own land; other players render as Boy/Girl characters.
