# Native Kotlin design parity (2026-12-17)

Owner report: the native app design had changed from the shipping
GameVerse design. Audit found the Kotlin shell was generic Material:
no splash/welcome, text-glyph bottom nav, default cards/buttons,
different palette, no generated icons or hero/character art.

Fix: the native UI now mirrors `apps/android/www/index.html` exactly.

- Tokens: bg #0B0620, card #171038, card2 #1E1450, line #33256E,
  purple #7C3AED, violet #A855F7, text #F4F1FF, muted #A99FD6,
  gold #FBBF24; radial navy/purple background; window theme #0B0620.
- Flow: splash (logo ring + GAMEVERSE + tagline + load bar, min 4s)
  -> welcome (welcome.webp hero, Get Started / Login / Play as guest)
  -> login/register (logo header, labelled fields, gradient pill)
  -> main screens; logout returns to welcome.
- Bottom nav: Home/Discover/Games/Friends/Profile with the generated
  icon assets (home/compass/controller/friends/profile), navy bar,
  selected icon scaled + full opacity.
- Home: brand top bar (logo + GAMEVERSE, compass/chat/avatar),
  GV Coin pill with gv-coin.webp, featured hero with Play Now,
  Trending Games rail (158dp cards), Continue playing,
  Friends Playing Now, Boy/Girl character cards (boy.webp/girl.webp).
- Discover: pill search with compass icon, filter chips
  (Trending/Popular/Newest/All/Adventure/Obby/Racing/Simulator),
  2-column game grid.
- My Games: back + title, Installed/Favorites/Updates tabs,
  thumbnail rows with Play/Update/Uninstall, Storage Used card.
- Game details: 230dp hero, back button, title + verified check,
  rating pill + favorite/share round actions, one-line chips
  (category/mode/online/version), Play with Friend + Private toggle,
  gradient Play, Screenshots rail, About game, star rating card.
- Friends: title, search, Friends/Requests tabs, avatar rows,
  Add Friend outline button.
- Profile: settings icon, big gradient avatar, name/@user, stats,
  Boy/Girl cards, Inventory/GV Economy/Transaction History/Settings
  rows, edit profile, Log out outline button.
- Settings: Capacitor row list (Account, Security/MFA, Privacy,
  Notifications, Appearance, Help, About) with expandable detail;
  existing native settings (quality, camera, music/SFX, voice,
  notifications, native host test, build stamp) kept inside.
- Assets are single-source: `apps/android/www/assets` is bundled via
  the Gradle sourceSets assets dir; no second copy. Remote game
  thumbnails load with an in-memory cache, gradient + generated
  icon fallback (same hash as Capacitor).
- Resource-loading sheet and snackbar styled like Capacitor.

Guard: `scripts/check-native-design.mjs` (tokens, assets, screens,
no generic Material/glyph nav). Login-crash guard still passes
(section-prefixed LazyColumn keys preserved).

Limits: not compiled or phone-tested in this pass (no JDK in VM;
build/publish held by owner order). Favorites tab, inventory,
economy/transactions and Play-with-Friend room panel have no native
data layer yet, so they show the Capacitor empty states / honest
messages instead of fake data. Notifications screen is not ported;
the chat icon opens Friends.
