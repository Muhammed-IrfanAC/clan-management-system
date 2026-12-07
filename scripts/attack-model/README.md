# Attack model — fitting and evaluation

Fits the constants in `src/lib/cwl/attackModel.ts` (the chance that one war attack triples) and
checks them on weeks the fit never saw. Nothing here runs in the app; it is the offline half that
produces the numbers the app's pure module uses.

All data stays in `/data/` (git-ignored): it is prod player data and must never be committed.

## Inputs

| File | From |
|---|---|
| `attacks.csv` | `export_attacks.sql` against a **restored** prod dump (never against prod itself); includes each attack's map positions, for base strength |
| `misses.csv` | `export_misses.sql`, the same way: every real missed attack (not unused attacks in wars that ended 100%), for the reliability check |
| `league_weeks.csv` | `export_league_weeks.sql`, the same way: the Ranked weeks the app keeps (`ranked_league_weeks`, migration 050) |
| `ranked.csv` | `export_ranked.sql`, the same way: the stored Ranked attacks (`ranked_attacks`, migration 049), opponent TH corrected (migration 054) |
| `players.json`, `warlogs.json` | `fetch.mjs` — the CoC API's league history (~5 weeks), current profiles, war logs |
| `th_by_league-<date>.json` | ClashSpot's players-per-league chart per TH (`data/clashspot/`; see below) |

Since migration 048 the attacker's league and the war's battle modifier are stored with each attack,
and since migration 050 every finished week is kept, so the API's 5-week history only adds the newest
weeks. `model.py` merges the kept weeks into each account's history and treats an attack as imputed
only when it is older than THAT account's first known week.

## Steps

```bash
# 1. restore a prod dump into a scratch database in the local Supabase container
#    (or skip this and export from the local dev database, `-d postgres`, if it has been synced
#    alongside prod: the 2026-12-06 fit did, after checking its wars matched the last prod snapshot)
docker exec supabase_db_clan-management psql -U postgres -c "CREATE DATABASE prod_snapshot_<date>"
#    custom-format dump (.dump):
docker exec -i supabase_db_clan-management pg_restore -U postgres -d prod_snapshot_<date> --no-owner --no-privileges < data/prod-dumps/<dump>.dump
#    plain SQL dump (.sql) — the one "schema public already exists" error is harmless:
docker exec -i supabase_db_clan-management psql -U postgres -d prod_snapshot_<date> -q < data/prod-dumps/<dump>.sql

# 2. export the attacks and fetch what the database does not keep
D=data/calibration/<date> && mkdir -p $D
for f in attacks misses league_weeks ranked; do
  docker exec -i supabase_db_clan-management psql -U postgres -d prod_snapshot_<date> -At < scripts/attack-model/export_$f.sql > $D/$f.csv
done
node scripts/attack-model/fetch.mjs .env.local $D/attacks.csv $D

# 3. fit + evaluate (a venv outside the repo, e.g. in /tmp)
python3 -m venv /tmp/attack-model-venv && /tmp/attack-model-venv/bin/pip install -r scripts/attack-model/requirements.txt
/tmp/attack-model-venv/bin/python -I scripts/attack-model/model.py $D data/clashspot/th_by_league-<date>.json --export \
  --rating=0.4,0,0.3,1 --newcomer=0.6,4
```

Options after the ClashSpot file:

- `--export` — refit on everything and print the constants and parity fixtures (below).
- `--rating=prior,drift,bump,w_reg` / `--newcomer=size,fade` — the filter settings the app SHIPS. Without
  them the dev-tuned ones are used; pass the shipped ones so the newcomer tuning and the stepRating
  fixture match the app. (2026-11-27: the dev grid's pick was no better held out than 0.4,0,0.3,1.)
- `--previous=<older counts>.json@<ISO time>` — read leagues before that time on an older ClashSpot
  snapshot (league eras around a TH release). Tried at the TH19 release: within noise of one table, so
  the app uses only the current one.
- `--defender-th19=none|up|any` — how a TH19 *base* enters the fit: `none` (shipped) only through the
  attacker's TH and the hit-up step, `up` an extra cost for hitting up into one, `any` a defender term
  on every attack on one. Compare them on the **TH19 check** the script prints (fit before 2026-11-23,
  score the attacks involving a TH19 after it). On the 2026-11-27 data `none` won: early TH19 bases are
  mostly TH18 defences, and TH18s tripled 22 of 26 fresh hits up into one. Re-test as TH19 bases max out.
- `--th19-league` — fit TH19's own league correction instead of sharing TH18's. On 138 TH19 attacks it
  drove TH19's league weight to ≤ 0 (not identifiable yet); re-test once TH19 has a few hundred more.

ClashSpot (`https://clashspot.net/en/stats/players/home-village`) sits behind a Cloudflare check, so
save the page from a browser into `data/clashspot/` and pull the per-TH series out of its chart data
(each `{"label":"<TH>","color":"th<TH>","values":[…36 counts…]}` in the HTML-escaped JSON). Paste the new
rows into `PLAYERS_BY_TIER` in `attackModel.ts` too, and raise `MAX_TH` / add `TH_RELEASED_AT` in
`ranked/leagueWeeks.ts` after a TH release.

Run `fetch.mjs` soon after taking the dump: it fetches attackers active in the last six weeks, and
league history is only kept for about five.

## Reading the output

Two periods, both strictly later than what was fitted:

- **dev** (two weeks) — the base is fitted on everything before it and the rating settings are tuned
  on it.
- **test** (the last two ended Ranked weeks plus the current one) — the base is refitted on
  everything before it, the dev settings are frozen, and it is scored once.

A random split would leak, because one war's attacks would land on both sides. Lower log loss and
Brier are better, higher AUC (ranking) is better, and ECE is the calibration error. The old strength
table and the same table re-fitted are printed as the baselines.

`--export` refits on **all** attacks and prints the constants block for `attackModel.ts`, plus the
parity fixtures for `attackModel.test.ts`. Paste both, then run
`npx vitest run src/lib/cwl/attackModel.test.ts`.

## What the app adds at runtime

- The app rates accounts over the last 60 days of attacks only (`RATING_WINDOW_DAYS` in
  `ratingLoad.ts`). That was neutral against all history on held-out weeks, and it lets a rating keep
  up with a player who improved. `model.py` replays exactly that, rebuilding each day's ratings from
  the window before it (`run_windowed`).
- The newcomer discount (`RATING.newcomerPenalty` / `newcomerFadeAttacks`) is tuned on that replay, on
  attacks made: among grid settings within 0.0005 of the best dev score, the slowest fade wins.
  It counts the PLAYER's attacks, all linked accounts together (`person` in `attacks.csv`, from
  `player_accounts.person_id` as linked at the time of the dump; an unlinked account is its own
  player). A known player's alt is not a newcomer: counted per account, alts with under 8 attacks whose
  player had 15+ elsewhere tripled 83% against 73% predicted (n 65). Five-fold held out: no discount
  0.3895, per account 0.3883, per player 0.3880. An `attacks.csv` without the column falls back to
  per account, with a printed note.
- A player's accounts are otherwise NOT linked (tested 2026-12-03, not adopted): a rating shared
  across a person's accounts scored 0.3881 a quarter shared and 0.3897 fully shared against 0.3883 per
  account; a sibling's higher league and "the player's highest account" added nothing as features.
- Whether a planned attack is made at all is not modelled. `model.py` prints the real miss rate as a check
  (2026-11-27 data: 22 of 1,155 CWL slots, 1.9%). The discount that once stood here was tuned on every
  unused attack, 680 of 741 of which were unused attacks in regular wars already won 100%; scored on real
  misses it was worse than no discount (CWL slot log loss 0.488 → 0.514). A flat rate and the account's own
  miss record were tried and did no better than nothing. Re-test if a season shows many more real misses.
- Base strength (`baseRank`, `mapGap`) comes from the position columns of `attacks.csv`. The app computes
  the same from `opponent_lineup` and the members' map positions (`warPositions` in `attackModel.ts`), in
  `ratingLoad.ts` for the ratings and from the planned lineups for predictions. Held out over five
  two-week periods (rolling origin, not the single dev/test split above): 0.3941 → 0.3882, better in 4 of 5.
- The league feature is the percentile weighted by the TH's league spread (`SPREAD` / `LEAGUE_SPREAD`),
  with TH18's own fitted correction, carried as the best weekly standing of the last 8 weeks.
  `model.py` builds those weeks from `players.json`'s league history, with each week booked to the TH
  held for most of that week's attacks. The app reads them from `ranked_league_weeks` (migration 050), which a sync step keeps
  from the same API.
- **Ranked attacks as rating evidence** (`ranked.csv`; the section after the newcomer tuning). Ranked's own
  terms (a level per league band, a hit-up adjustment) are fitted on top of the war base as an offset,
  with only data before each period; the Ranked attacks then enter the windowed rating at weight
  `w_rank` (the fifth rating setting), tuned on dev and scored once on test, on WAR attacks only. `--export`
  prints `RANKED` for `attackModel.ts` and parity fixtures for `rankedLogit` and the filter. 2026-12-06
  (local data): dev picked 0.35, test 0.3883 → 0.3798, CWL 0.3961 → 0.3867.

## Caveats

- Kept weeks start 2026-09-28, so attacks before that still get an *imputed* league, which the model
  flags (2026-11-27: 4.1k of 7.5k usable attacks, nearly all July–September; October is covered).
  This keeps shrinking as the oldest attacks leave the data.
- The standard test period (from 2026-11-09 on the 2026-11-27 data) cannot score anything TH19: the base
  is fitted on data before it, which has no TH19. TH19 was checked separately, fitting on everything
  before 2026-11-23 and scoring that week.
- The TH19 terms are still those of the release's first 11 days (138 TH19 attacks): the model gives a
  median TH19 a lower chance on a TH19 base than a median TH18. Refit on a dump taken after the December
  2026 CWL, re-test `--defender-th19`, and compare the draft's predicted stars with each TH's actual ones.
- Two-or-more-level hit-ups by TH15+ read about five points high held out (CWL: 53% predicted, 47.5%
  tripled), and nothing held out includes a hit-up into a TH19.
- With one test period of about 30 wars, the rating's edge over base + league is consistent but not
  yet statistically confirmed. Re-run it as data grows.
- The ClashSpot counts are a snapshot (2026-12-03; TH19 was still growing about 20% a week then). A new TH release or a league rework shifts the
  percentiles — the TH19 release moved Legend III+ from the top 2.6% of TH18s to the top 0.19% — so
  refresh them along with the fit.
