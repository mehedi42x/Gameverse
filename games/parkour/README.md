# Sky Parkour

A parkour course of 26 floating platforms over the void, with 3 checkpoint
flags and a FINISH gate. Falling respawns the player at the last checkpoint;
the score is the fastest completion time (best time is kept on the device).

**This game is NOT built into the Android app.** Owner rule: the app contains
no inbuilt game — every game must be deployed from a developer account.
Sky Parkour is deployed like any other developer game:

1. Log in on the website and enable developer access (same account as player).
2. Developer Portal → create a game draft titled **Sky Parkour**.
3. In that game's **Deploy a version** form, upload `scene.json` from this
   folder (version `1.0.0`) and deploy. The manifest is auto-built from the
   game title with the protected Boy/Girl character system.
4. Click **Publish** on the deployed version.
5. The game then appears in the Android app's Games list; tapping Play fetches
   `GET /api/games/:id/scene` and runs the platform's generic runtime on this
   scene data. Until it is published, the app shows "No games published yet".

- `manifest.json` — reference game metadata. `maxPlayers: 50` is the platform
  room target; the current runtime build is single-player in the Android app.
- `scene.json` — spawn point, platform layout (`x`, top `y`, width `w`,
  height `h`), checkpoints, finish rectangle and void level. This file is the
  deployable source of truth; it is not embedded in the app.

Characters are the protected platform Boy/Girl: players choose one, and
movement/animation stay platform-controlled, as in every GameVerse game.
Gameplay is Android-app only; the website is for account/developer/download.
