-- 056: attack groups as a way a clan assigns targets.
--
-- `cwl_season_clans.targeting` (migration 046) says how a clan's players pick their base in a war.
-- 'mirror' — position k hits position k — was the only mode in use. 'groups' cuts the enemy map into
-- blocks of five bases and gives each block five of our attackers, who settle among themselves who
-- takes which (src/lib/cwl/attackGroups.ts). It is chosen per clan per season, so one clan can try
-- it while another stays on mirror.
--
-- The CHECK is replaced, whatever name it was created under.

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'cwl_season_clans'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%targeting%'
  LOOP
    EXECUTE format('ALTER TABLE cwl_season_clans DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE cwl_season_clans
  ADD CONSTRAINT cwl_season_clans_targeting_check
  CHECK (targeting IN ('mirror', 'groups', 'optimal'));
