-- 054: the battle log's opponent TH is one level low; store it raw and derive the real one.
--
-- `opponentTownHallLevel` in /players/{tag}/battlelog reads one below the opponent's town hall: 57 of
-- 60 opponents checked against their profiles on 2026-12-06 were exactly one higher (the other three
-- two, most likely upgraded since), and no stored row had ever shown a TH19 opponent, even for our
-- TH19s. Every `ranked_attacks.opponent_th` so far is therefore one too low.
--
-- The raw value moves to `opponent_th_api` and `opponent_th` becomes a generated column, raw + 1:
-- - every existing row is corrected by this migration, and the correction lives in one place;
-- - a sync still running the old code after this migration and before the new deploy writes
--   `opponent_th` explicitly, which a generated column refuses. Its insert fails instead of storing a
--   wrong value; attackSync stamps an account only after its rows land, so the next pass reads that
--   log again and stores the attacks correctly.
ALTER TABLE ranked_attacks RENAME COLUMN opponent_th TO opponent_th_api;
ALTER TABLE ranked_attacks ADD COLUMN opponent_th integer GENERATED ALWAYS AS (opponent_th_api + 1) STORED;

COMMENT ON COLUMN ranked_attacks.opponent_th_api IS 'opponentTownHallLevel as the battle log reports it: one level below the real TH.';
COMMENT ON COLUMN ranked_attacks.opponent_th IS 'The opponent''s town hall: the battle log''s value + 1.';
