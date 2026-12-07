-- 055: what a day's rating snapshot showed, so the Strength page can draw how accounts moved.
--
-- Migration 053 kept each day's rating, war record and carried league, but not the strength the page
-- ranks by, nor the TH and league it was computed from: a past day could not be shown as it was. Each
-- row now also stores those, and each day the label cut-offs it was ranked with (familyStrength.ts
-- `familyCuts`) and the model version that computed it (attackModel.ts RATING_MODEL). A day computed
-- by an older model is recomputed by the sync step, newest first, so the history is on one model.
ALTER TABLE cwl_rating_snapshots
  ADD COLUMN IF NOT EXISTS th_level INT,
  ADD COLUMN IF NOT EXISTS league_tier INT,   -- tier ordinal (league_tier_id − 105000000)
  ADD COLUMN IF NOT EXISTS skill DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS rank INT;          -- family rank that day; NULL = unranked

ALTER TABLE cwl_rating_snapshot_days
  ADD COLUMN IF NOT EXISTS model TEXT,
  ADD COLUMN IF NOT EXISTS cuts JSONB;        -- { goatFrom, strongFrom, mediumFrom }

CREATE INDEX IF NOT EXISTS idx_cwl_rating_snapshots_tag_day ON cwl_rating_snapshots (player_tag, day);
