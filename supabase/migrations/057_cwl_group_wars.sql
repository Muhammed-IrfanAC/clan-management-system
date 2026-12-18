-- 057: every war of our clans' CWL groups, and the opposing players' profiles.
--
-- The planner scored a future opponent by its TH mix alone (cwl_group_clans, migration 046): two clans
-- with the same town halls read as equally strong, however well or badly they attack. The league group
-- lists every round's war tags, and /clanwarleagues/wars/{tag} serves all four wars of a round, the
-- other clans' wars against each other as well as ours. That is where a clan's offence can be read
-- from: how often it triples, against which bases, and how often it misses. The API serves them only
-- while the group is live, so live.ts stores each one as it polls, and keeps polling it until it ends.
--
-- cwl_group_wars: one row per war in the group, keyed by its war tag. Both sides are kept whole as JSON
-- (src/lib/cwl/groupWars.ts, `GroupWarSide`): the lineup with TH and map position, and every attack
-- with its target, stars, destruction and order. A war shared by two family clans' groups is one row.
CREATE TABLE IF NOT EXISTS cwl_group_wars (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  season_id UUID NOT NULL REFERENCES cwl_seasons(id) ON DELETE CASCADE,
  war_tag TEXT NOT NULL,
  round_number INTEGER NOT NULL,
  state TEXT NOT NULL,
  team_size INTEGER,
  start_time TIMESTAMPTZ,
  end_time TIMESTAMPTZ,
  clan_tag TEXT NOT NULL,
  opponent_tag TEXT NOT NULL,
  clan JSONB NOT NULL,
  opponent JSONB NOT NULL,
  polled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (season_id, war_tag)
);

CREATE INDEX IF NOT EXISTS idx_cwl_group_wars_season_clan ON cwl_group_wars (season_id, clan_tag);
CREATE INDEX IF NOT EXISTS idx_cwl_group_wars_season_opponent ON cwl_group_wars (season_id, opponent_tag);

-- cwl_group_players: the profile of each player signed up by another clan of the group, read once a
-- day while the season runs (src/lib/cwl/groupPlayerSync.ts). The attack model reads an attacker by
-- TH and Ranked league; for our own accounts both are synced, for theirs only the profile has them.
-- `league_history` is the finished Ranked weeks the API serves (about five), as [{ season, tier }]:
-- this week's tier alone misses a player who was unranked this week or dropped a league at the reset.
CREATE TABLE IF NOT EXISTS cwl_group_players (
  season_id UUID NOT NULL REFERENCES cwl_seasons(id) ON DELETE CASCADE,
  player_tag TEXT NOT NULL,
  clan_tag TEXT,
  name TEXT,
  th_level INTEGER,
  league_tier_id INTEGER,
  league_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  war_stars INTEGER,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (season_id, player_tag)
);

-- The CWL league each family clan plays the season in (e.g. Master League I), read from the clan
-- profile once per season: it decides how many clans of the group go up and down.
ALTER TABLE cwl_season_clans
  ADD COLUMN IF NOT EXISTS war_league_id INTEGER,
  ADD COLUMN IF NOT EXISTS war_league_name TEXT;

-- Migration 042: API roles get nothing, RLS on with no policies, only the app's role is granted.
ALTER TABLE cwl_group_wars ENABLE ROW LEVEL SECURITY;
ALTER TABLE cwl_group_players ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON cwl_group_wars TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON cwl_group_players TO service_role;
