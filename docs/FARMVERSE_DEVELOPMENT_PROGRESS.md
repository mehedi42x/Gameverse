# FarmVerse Development Progress

Updated 2026-12-15. Honest statuses: **COMPLETED** = implemented in code in
this increment (runtime farming/shop/market/inventory/cloud save, FarmVerse
scene, Studio farming template/palette) — **not** device-tested and **not**
published yet. **BLOCKED** = waiting on parent publish, device test, a
provider/approval, or server-authoritative economy work. **NOT STARTED** =
not built; nothing below claims audio, custom model/texture upload, daily
tasks, or decorations placement.

**Counts:** COMPLETED 39 · IN PROGRESS 2 · BLOCKED 7 · NOT STARTED 41 · total 89

Key facts:

- Contract: scene v4 `scene.farming` = {enabled: true,
  currencyName: "Farm Coins", startingCoins: 500, plots: [{id,x,y,z} x12],
  shop: {x,y,z}, market: {x,y,z}, crops: [10 crops carrot..watermelon
  with seedPrice/sellPrice/growthSec/yield/color/unlockLevel]}.
  Plot/shop/market `y` is ground level; shop/market are walkable interaction
  points in front of their buildings; plot ids match the `plot` objects.
- Farm Coins are game-local only (not GV Coin, not real money). The farm
  economy is **save-based** (cloud save), not server-authoritative.
- Studio: `plot`/`shop`/`market`/`barn` palette types, "Farming template"
  button + **Farm** in the template list; farming config is typed,
  normalized, validated, and preserved on load/save/deploy. Farming scenes
  are open-ended (no finish gate required).
- Publish is pending parent: FarmVerse is deployed/published from a
  developer account like any other game — never an inbuilt game.

## Foundation & Scene (001-010)

| Task | Name | Status | Notes |
|---|---|---|---|
| 001 | Scene v4 farming config contract | COMPLETED | `scene.farming` {enabled,currencyName,startingCoins,plots,shop,market,crops}; API validates it on deploy |
| 002 | Farm ground / meadow layout | COMPLETED | `games/farmverse/scene.json` + Studio Farm template ground |
| 003 | Farmhouse placement | COMPLETED | House object in scene + template |
| 004 | Trees & scenery props | COMPLETED | Trees/fence/pond/hills/flowers in scene; trees in template |
| 005 | Barn object | COMPLETED | `barn` type in scene, Studio palette + template |
| 006 | Spawn point / player start | COMPLETED | Scene + template spawn, open-ended (no finish, 99 lives) |
| 007 | Sky / fog ambience | COMPLETED | Scene v4 sky in scene + template |
| 008 | Studio farming validation | COMPLETED | Studio `validate()` checks plots/shop/market/crops; farming scenes need no finish gate |
| 009 | Studio load/save preserves farming | COMPLETED | Typed `Scene.farming`, `normalizeFarming()`, serialize/autosave/export keep it |
| 010 | Deploy preserves farming | BLOCKED | Studio sends farming on deploy; live deploy/publish pending parent |

## Farming Core (011-028)

| Task | Name | Status | Notes |
|---|---|---|---|
| 011 | 12 farm plots layout | COMPLETED | 4x3 grid; plot ids match `plot` objects 1:1 |
| 012 | Plot object type in Studio palette | COMPLETED | `plot` default 4x0.4x4 soil brown, non-solid |
| 013 | Planting seeds on empty plot | COMPLETED | Runtime farming |
| 014 | Crop growth timer | COMPLETED | Runtime, per-crop `growthSec` |
| 015 | Crop growth progression | COMPLETED | Runtime farming |
| 016 | Harvest mature crop | COMPLETED | Runtime farming, `yield` items per plot |
| 017 | Plot reset after harvest | COMPLETED | Runtime farming loop |
| 018 | 10-crop catalogue carrot to watermelon | COMPLETED | Carrot, potato, tomato, wheat, corn, cabbage, strawberry, pumpkin, sunflower, watermelon |
| 019 | Crop seed/sell price balancing | COMPLETED | Config values in scene + template (not playtested on device) |
| 020 | Crop unlock levels | COMPLETED | `unlockLevel` 1-10 in contract; selling progresses unlocks |
| 021 | Watering system | NOT STARTED |  |
| 022 | Fertilizer / growth boosters | NOT STARTED |  |
| 023 | Crop withering / pests | NOT STARTED |  |
| 024 | Seasons / weather effects | NOT STARTED |  |
| 025 | Farming XP / level UI beyond unlocks | NOT STARTED | Only `unlockLevel` progression exists |
| 026 | Plot expansion (unlock more plots) | NOT STARTED | Fixed 12 plots |
| 027 | Auto-harvest / helpers | NOT STARTED |  |
| 028 | Farming tutorial / onboarding | NOT STARTED | Signs + farmer NPC tips only |

## Shop (029-038)

| Task | Name | Status | Notes |
|---|---|---|---|
| 029 | Shop object type + placement | COMPLETED | `shop` palette type; interaction point in front of building |
| 030 | Seed shop UI | COMPLETED | Runtime shop |
| 031 | Buy seeds with Farm Coins | COMPLETED | Runtime shop |
| 032 | Starting coins 500 | COMPLETED | `startingCoins: 500` in scene + template |
| 033 | Shop stock limits / restock | NOT STARTED |  |
| 034 | Tools shop (hoe, watering can) | NOT STARTED |  |
| 035 | Decoration shop | NOT STARTED | Decorations placement not started (077) |
| 036 | Daily shop deals | NOT STARTED |  |
| 037 | Farmer NPC tips | COMPLETED | NPC object with message in scene |
| 038 | Bulk buy / quantity picker | NOT STARTED | Not claimed; single purchases only |

## Market & Economy (039-050)

| Task | Name | Status | Notes |
|---|---|---|---|
| 039 | Market object type + placement | COMPLETED | `market` palette type; interaction point in front of building |
| 040 | Sell harvested crops | COMPLETED | Runtime market |
| 041 | Farm Coins currency | COMPLETED | Game-local only, not GV Coin / real money; platform never mints it |
| 042 | Dynamic market prices | NOT STARTED | Fixed `sellPrice` per crop |
| 043 | Orders / contracts board | NOT STARTED |  |
| 044 | GV Coin conversion for Farm Coins | NOT STARTED | No conversion back, per G Coin rules |
| 045 | Real-money purchases | BLOCKED | Disabled pending verified provider + explicit approval |
| 046 | Server-authoritative farm economy | BLOCKED | Economy is save-based (cloud save), not server-authoritative |
| 047 | Anti-cheat economy validation | BLOCKED | Depends on server-authoritative economy (046) |
| 048 | Richest-farmer leaderboard | NOT STARTED |  |
| 049 | Player-to-player trading | NOT STARTED |  |
| 050 | Gifts to friends | NOT STARTED |  |

## Inventory (051-058)

| Task | Name | Status | Notes |
|---|---|---|---|
| 051 | Inventory UI | COMPLETED | Runtime inventory |
| 052 | Seed inventory counts | COMPLETED | Runtime inventory |
| 053 | Harvested crop inventory | COMPLETED | Runtime inventory |
| 054 | Inventory in cloud save | COMPLETED | Persisted with farm state |
| 055 | Inventory capacity / storage upgrade | NOT STARTED |  |
| 056 | Item sorting / filtering | NOT STARTED |  |
| 057 | Tool inventory | NOT STARTED |  |
| 058 | Barn storage inventory | NOT STARTED | Barn is a scene object only |

## Cloud Save & Multiplayer (059-066)

| Task | Name | Status | Notes |
|---|---|---|---|
| 059 | Cloud save of farm state | COMPLETED | Save-based farm economy |
| 060 | Cloud load / restore farm | COMPLETED |  |
| 061 | Offline save queue / sync retry | NOT STARTED |  |
| 062 | Multi-device save conflict resolution | NOT STARTED |  |
| 063 | Visiting other players' farms | NOT STARTED |  |
| 064 | Multiplayer co-op farming | NOT STARTED |  |
| 065 | Proximity voice verified on farm | NOT STARTED | Platform feature; not verified in FarmVerse |
| 066 | Room text chat verified on farm | NOT STARTED | Platform feature; not verified in FarmVerse |

## Studio (067-074)

| Task | Name | Status | Notes |
|---|---|---|---|
| 067 | Farming template button | COMPLETED | Toolbar button creates Farm scene v4 with farming config |
| 068 | Farm in template list | COMPLETED | Templates dropdown: Farm, Parkour, Collect Coins, Adventure Map, Obby, Empty |
| 069 | Plot/shop/market/barn palette types | COMPLETED | Defaults, colors, icons, viewport rendering |
| 070 | Farming config defaults in template | COMPLETED | Farm Coins, 500, 12 plots, shop, market, 10 crops |
| 071 | Studio farming panel | COMPLETED | Enable toggle, currency name, starting coins, plots/shop/market/crops summary |
| 072 | Custom model upload for farm objects | NOT STARTED | Custom models/textures upload not built |
| 073 | Custom texture upload | NOT STARTED | Built-in textures only |
| 074 | Visual crop/price editor in Studio | NOT STARTED | Crops come from template / imported JSON |

## Polish, Audio & Content (075-082)

| Task | Name | Status | Notes |
|---|---|---|---|
| 075 | Farm background music | NOT STARTED | Audio not started |
| 076 | Farming sound effects | NOT STARTED | Audio not started |
| 077 | Decorations placement | NOT STARTED |  |
| 078 | Animals / livestock | NOT STARTED | Barn object only |
| 079 | Daily tasks / quests | NOT STARTED |  |
| 080 | Achievements | NOT STARTED |  |
| 081 | Day/night cycle | NOT STARTED |  |
| 082 | Farm thumbnail / artwork | IN PROGRESS | Artwork generated (`games/farmverse/thumbnail.webp`); publish pending parent |

## Testing & Release (083-089)

| Task | Name | Status | Notes |
|---|---|---|---|
| 083 | Studio website build verification | COMPLETED | `npm run build` in `apps/website` passes (tsc + vite) |
| 084 | Runtime farming integration tests | IN PROGRESS | Backend farmverse tests exist; full integration report pending parent |
| 085 | Device test on Android | BLOCKED | Awaiting device test (movement, farming loop, shop/market, HUD) |
| 086 | Performance test (50 players/room) | NOT STARTED |  |
| 087 | Publish FarmVerse game | BLOCKED | Pending parent: deploy + publish from developer account, no inbuilt game |
| 088 | APK rebuild with farming runtime | BLOCKED | Pending parent / device test |
| 089 | Release notes / player announcement | NOT STARTED |  |
