-- Every stored finished Ranked week (ranked_league_weeks, migration 050) as one CSV, so model.py reads
-- the same weeks the app does instead of only the ~5 the league history API still serves. Run against a
-- RESTORED prod dump, never against prod itself:
--   psql -At -f scripts/attack-model/export_league_weeks.sql > data/calibration/league_weeks.csv
COPY (
  SELECT player_tag, league_season_id, league_tier_id, th_level, first_seen_at
  FROM ranked_league_weeks
  ORDER BY player_tag, league_season_id
) TO STDOUT WITH CSV HEADER;
