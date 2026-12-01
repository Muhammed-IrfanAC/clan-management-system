-- League weeks booked to a TH before that TH existed.
--
-- `ranked/leagueWeeks.ts` books a week with no war rows to go by to the account's TH NOW. An account first
-- read after upgrading to TH19 (released 2026-11-16 05:00 UTC, the start of that Ranked week) therefore had
-- its older weeks stored as TH19 weeks — on the 2026-11-27 dump, 32 rows of 8 accounts — and the attack
-- model read those tiers on TH19's far less selective league table. The sync now caps the fallback at the
-- TH out by the week's end (`releasedTh`); this fixes the rows already written (ON CONFLICT DO NOTHING
-- never revisits them). A TH19 account was a TH18 the week before the release; earlier weeks are booked
-- the same way, the best guess without war rows.
UPDATE ranked_league_weeks
SET th_level = 18
WHERE th_level >= 19
  AND league_season_id + 7 * 86400 <= 1794805200; -- the week ended by 2026-11-16 05:00 UTC
