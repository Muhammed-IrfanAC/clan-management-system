-- Every REAL missed attack in an ended war (regular + CWL) as one CSV, for the reliability check of the
-- attack model (model.py). Run against a RESTORED prod dump, never against prod itself:
--   psql -At -f scripts/attack-model/export_misses.sql > data/calibration/misses.csv
--
-- An unused attack in a regular war that ended with every base tripled is NOT a miss: there was nothing
-- left to hit. Counting those (680 of 741 "misses" on the 2026-11-27 data) is what the retired
-- reliability discount was tuned on. CWL gives one attack each, so an unused one is always a miss.
COPY (
  SELECT 'regular' AS kind, m.round_id, m.player_tag, m.th_level, r.end_time,
         greatest(coalesce(r.attacks_per_member, 2) - m.attacks_used, 0) AS missed
  FROM war_members m JOIN war_rounds r ON r.id = m.round_id
  WHERE r.state = 'warEnded' AND r.end_time IS NOT NULL AND m.attacks_used < coalesce(r.attacks_per_member, 2)
    AND coalesce(r.our_stars, 0) < 3 * r.team_size
  UNION ALL
  SELECT 'cwl', m.round_id, m.player_tag, m.th_level, r.end_time, 1 - m.attacks_used
  FROM cwl_war_members m JOIN cwl_rounds r ON r.id = m.round_id
  WHERE r.state = 'warEnded' AND r.end_time IS NOT NULL AND m.attacks_used < 1
) TO STDOUT WITH CSV HEADER;
