-- Each account's attack-model rating, stored once a day as of 06:00 UTC (lib/cwl/ratingSnapshot.ts).
--
-- Ratings used to be recomputed on every load, so a war plan moved whenever someone attacked: a
-- leader planning the next war while the current one was still being fought saw the lineup reshuffle
-- under them. The strength page, the war planner and the roster draft now read the day's stored
-- ratings, and a day starts at 06:00 UTC.
--
-- `cwl_rating_snapshots` holds one row per account per day: the rating (AccountRating), the war
-- record behind it and the carried league standing, as JSON in the app's own shapes; NULL = none
-- (an account without usable attacks is unrated, one whose current tier is its best has no carry).
-- `cwl_rating_snapshot_days` marks a day as taken, which is the sync step's daily gate. Rows are
-- kept: about 150 a day, and they are the record of how ratings moved.

CREATE TABLE IF NOT EXISTS cwl_rating_snapshots (
  day DATE NOT NULL,
  player_tag TEXT NOT NULL,
  as_of TIMESTAMPTZ NOT NULL,
  rating JSONB,
  record JSONB,
  carry JSONB,
  PRIMARY KEY (day, player_tag)
);

CREATE TABLE IF NOT EXISTS cwl_rating_snapshot_days (
  day DATE PRIMARY KEY,
  as_of TIMESTAMPTZ NOT NULL,
  taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accounts INT NOT NULL
);

ALTER TABLE cwl_rating_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE cwl_rating_snapshot_days ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON cwl_rating_snapshots TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON cwl_rating_snapshot_days TO service_role;
