# packages/ui-components

Status: **Phase 3 core implemented and tested.**

## Implemented

- `src/index.ts` — framework-agnostic UI component descriptors and helpers
  shared by the website and the Android app shell (no React dependency):
  - Button and card descriptors with props validation (`createButton`,
    `createCard`, `validateButtonProps`, `validateCardProps`), including
    https-only image URLs and initials thumbnail fallbacks.
  - `createGameCard(game, surface, options)` — discovery/library game card.
    Enforces the platform rule that gameplay is Android-only: on the
    website a playable game offers "Get the Android app to play" instead of
    a Play action; unpublished games are never playable.
  - Formatting helpers: `formatPlayerCount` (clamped to the 50-player room
    maximum), `formatVersion`, `formatCount`/`formatPlayCount`,
    `truncateText`, `escapeHtml`, `gameStatusLabel`, `characterLabel`,
    `initialsPlaceholder`.

## Pending

- Actual rendered components in the website (React) and Android shell that
  consume these descriptors — wiring is Phase 3/5 UI work.
- Theming/design tokens, icons, and accessibility audit of rendered output.

## Commands

```bash
node --test packages/ui-components/test/*.test.ts
./node_modules/.bin/tsc -p packages/ui-components/tsconfig.json
```
