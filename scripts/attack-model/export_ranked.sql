-- Every stored Ranked attack (ranked_attacks, migration 049) as one CSV, for the Ranked part of model.py.
-- Run against a RESTORED prod dump, never against prod itself:
--   psql -At -f scripts/attack-model/export_ranked.sql > data/calibration/ranked.csv
--
-- defender_th is the opponent's real town hall. The battle log reports it one level low; migration 054
-- keeps the raw value in opponent_th_api and derives opponent_th = raw + 1, so a dump from before 054
-- (no opponent_th_api column) still holds the raw value and gets the + 1 here.
-- `person` is the attacker's linked person, for the newcomer discount (as in export_attacks.sql).
COPY (
  SELECT r.player_tag AS attacker_tag, r.battle_at, r.attacker_th,
         CASE WHEN to_jsonb(r) ? 'opponent_th_api' THEN r.opponent_th ELSE r.opponent_th + 1 END AS defender_th,
         r.attacker_league_tier_id, r.stars, r.destruction, pa.person_id AS person
  FROM ranked_attacks r
  LEFT JOIN player_accounts pa ON pa.player_tag = r.player_tag
  WHERE r.attacker_th IS NOT NULL AND r.opponent_th IS NOT NULL
  ORDER BY r.battle_at
) TO STDOUT WITH CSV HEADER;
