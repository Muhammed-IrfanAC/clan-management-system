-- 058: the daily strength post (src/lib/cwl/strengthPostNotify.ts).
--
-- Once a rating day, from 07:00 UTC, the sync posts the family's strength ranking to Discord, read from
-- that day's 06:00 snapshot (migrations 053 and 055). `strength_posted_at` is the once-a-day gate: it is
-- set as a claim before the message is sent and cleared again when nothing could be sent, so a Discord
-- failure is retried by the next sync and no day is posted twice.
--
-- The channel is its own setting and, unlike the other purpose channels, blank means OFF rather than
-- "inherit the next channel": a list naming every account should only go where leadership put it.

ALTER TABLE cwl_rating_snapshot_days
  ADD COLUMN IF NOT EXISTS strength_posted_at TIMESTAMPTZ;

INSERT INTO settings (key, value, description) VALUES
  ('discord_strength_channel_id', '""',
   'Channel id (bot) for the daily strength ranking, posted from 07:00 UTC. Blank = not posted.')
ON CONFLICT (key) DO NOTHING;
