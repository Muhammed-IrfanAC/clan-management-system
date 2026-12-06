-- Every attack (regular + CWL) as one CSV, labelled the way src/lib/warStats/attackClass.ts labels
-- them: fresh (first hit on the base), cleanup (hit before, not tripled), dead (already tripled).
-- Run against a RESTORED prod dump (see README.md), never against prod itself:
--   psql -At -f scripts/attack-model/export_attacks.sql > data/calibration/attacks.csv
-- Columns added by migration 048 are read through to_jsonb so older dumps (without them) still work.
--
-- Map positions (for the model's base strength, attackModel.ts `warPositions`): def_slot / def_n is the
-- base's place in the opponent lineup (1 = top) and that lineup's size, def_eff_th the TH the base plays
-- as (its own, or the lowest TH above it on the map: `playedAsThs`), def_in_th / def_n_th its place among
-- the bases playing as that TH, att_slot / att_n the attacker's place in our lineup. Slots are RANKS of
-- the stored map positions, which have gaps in CWL.
--
-- `person` is the attacker's linked person (player_accounts.person_id, empty when unlinked): the
-- newcomer discount counts a PLAYER's attacks across all their accounts (model.py `newcomer_offset`).
COPY (
  WITH a AS (
    SELECT 'regular' AS kind, r.id AS round_id, c.display_name AS clan, c.clan_tag, r.end_time,
           to_jsonb(r) ->> 'battle_modifier' AS battle_modifier,
           x.attack_order, x.attacker_tag, x.attacker_th, x.defender_tag, x.defender_th, x.stars,
           x.first_seen_at, (to_jsonb(x) ->> 'attacker_league_tier_id')::int AS attacker_league_tier_id
    FROM war_attacks x JOIN war_rounds r ON r.id = x.round_id JOIN clans c ON c.id = r.clan_id
    UNION ALL
    SELECT 'cwl', r.id, c.display_name, c.clan_tag, r.end_time, NULL,
           x.attack_order, x.attacker_tag, x.attacker_th, x.defender_tag, x.defender_th, x.stars,
           x.first_seen_at, (to_jsonb(x) ->> 'attacker_league_tier_id')::int
    FROM cwl_war_attacks x JOIN cwl_rounds r ON r.id = x.round_id JOIN clans c ON c.id = r.clan_id
  ), opp AS (
    SELECT r.id AS round_id, e ->> 'tag' AS tag, (e ->> 'th')::int AS th, (e ->> 'pos')::int AS pos
    FROM war_rounds r, jsonb_array_elements(r.opponent_lineup) e
    UNION ALL
    SELECT r.id, e ->> 'tag', (e ->> 'th')::int, (e ->> 'pos')::int
    FROM cwl_rounds r, jsonb_array_elements(r.opponent_lineup) e
  ), played AS (
    -- The TH each base plays as (attackModel.ts `playedAsThs`): its own, or the lowest TH above it.
    SELECT round_id, tag, pos,
           least(th, coalesce(min(th) OVER (PARTITION BY round_id ORDER BY pos ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), th)) AS def_eff_th
    FROM opp
  ), defender AS (
    SELECT round_id, tag, def_eff_th,
           rank() OVER (PARTITION BY round_id ORDER BY pos) AS def_slot, count(*) OVER (PARTITION BY round_id) AS def_n,
           rank() OVER (PARTITION BY round_id, def_eff_th ORDER BY pos) AS def_in_th, count(*) OVER (PARTITION BY round_id, def_eff_th) AS def_n_th
    FROM played
  ), ours AS (
    SELECT round_id, player_tag AS tag, map_position AS pos FROM war_members WHERE map_position IS NOT NULL
    UNION ALL
    SELECT round_id, player_tag, map_position FROM cwl_war_members WHERE map_position IS NOT NULL
  ), attacker AS (
    SELECT round_id, tag, rank() OVER (PARTITION BY round_id ORDER BY pos) AS att_slot, count(*) OVER (PARTITION BY round_id) AS att_n
    FROM ours
  )
  SELECT a.*, CASE WHEN prior IS NULL THEN 'fresh' WHEN prior >= 3 THEN 'dead' ELSE 'cleanup' END AS label,
         d.def_slot, d.def_n, d.def_in_th, d.def_n_th, d.def_eff_th, u.att_slot, u.att_n, pa.person_id AS person
  FROM (
    SELECT a.*, max(stars) OVER (PARTITION BY round_id, defender_tag ORDER BY attack_order
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prior
    FROM a
  ) a
  LEFT JOIN defender d ON d.round_id = a.round_id AND d.tag = a.defender_tag
  LEFT JOIN attacker u ON u.round_id = a.round_id AND u.tag = a.attacker_tag
  LEFT JOIN player_accounts pa ON pa.player_tag = a.attacker_tag
  ORDER BY first_seen_at
) TO STDOUT WITH CSV HEADER;
