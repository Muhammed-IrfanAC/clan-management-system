-- Leaders' decisions in the CWL roster draft (cwl/draft.ts) that only the draft reads.
--
-- Leadership forms the rosters top clan first, strongest first, and overrides the ranking two ways:
--   not_main  crossed out of the main clans (9.0, 9.1): the account may still play in a mini clan.
--   force     forced into one clan (`clan_id`) even though the ranking did not pick it: it takes a
--             lineup place there, and no other clan drafts it.
-- Out of CWL altogether is a different, stronger statement with more readers — the allocation engine
-- and the war planner — so it stays a season opt-out (cwl_season_optouts), not a row here.
--
-- One row per (season, account, kind): an account can be both kept out of the main clans and forced
-- into a mini clan, and removing the force leaves the cross-out. Same keying as the opt-outs: no foreign
-- key onto player_accounts (a decision should survive an account leaving), cascading with its season.
CREATE TABLE IF NOT EXISTS cwl_draft_overrides (
  season_id UUID NOT NULL REFERENCES cwl_seasons(id) ON DELETE CASCADE,
  player_account_tag TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('not_main', 'force')),
  clan_id UUID REFERENCES clans(id) ON DELETE CASCADE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (season_id, player_account_tag, kind),
  CHECK ((kind = 'force') = (clan_id IS NOT NULL))
);

ALTER TABLE cwl_draft_overrides ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON cwl_draft_overrides TO service_role;
