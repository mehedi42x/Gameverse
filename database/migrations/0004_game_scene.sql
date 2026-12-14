-- Developer-deployed game scenes.
-- No game is built into the Android app: every playable game is deployed
-- from a developer account as a version carrying its scene JSON here.
-- The app fetches the published version's scene via GET /api/games/:id/scene.
ALTER TABLE game_versions ADD COLUMN scene_json TEXT;
