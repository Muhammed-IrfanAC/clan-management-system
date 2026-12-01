# Attack model — fitting and evaluation

Fits the constants in `src/lib/cwl/attackModel.ts` (the chance that one war attack triples) and
checks them on weeks the fit never saw. Nothing here runs in the app; it is the offline half that
produces the numbers the app's pure module uses.

All data stays in `/data/` (git-ignored): it is prod player data and must never be committed.

## Inputs

| File | From |
|---|---|
| `attacks.csv` | `export_attacks.sql` against a **restored** prod dump (never against prod itself) |
| `misses.csv` | `export_misses.sql`, the same way: every missed attack, for the reliability part |
| `league_weeks.csv` | `export_league_weeks.sql`, the same way: the Ranked weeks the app keeps (`ranked_league_weeks`, migration 050) |
| `players.json`, `warlogs.json` | `fetch.mjs` — the CoC API's league history (~5 weeks), current profiles, war logs |
| `th_by_league-<date>.json` | ClashSpot's players-per-league chart per TH (`data/clashspot/`; see below) |

Since migration 048 the attacker's league and the war's battle modifier are stored with each attack,
and since migration 050 every finished week is kept, so the API's 5-week history only adds the newest
weeks. `model.py` merges the kept weeks into each account's history and treats an attack as imputed
only when it is older than THAT account's first known week.

## Steps

```bash
# 1. restore a prod dump into a scratch database in the local Supabase container
docker exec supabase_db_clan-management psql -U postgres -c "CREATE DATABASE prod_snapshot_<date>"
#    custom-format dump (.dump):
docker exec -i supabase_db_clan-management pg_restore -U postgres -d prod_snapshot_<date> --no-owner --no-privileges < data/prod-dumps/<dump>.dump
#    plain SQL dump (.sql) — the one "schema public already exists" error is harmless:
docker exec -i supabase_db_clan-management psql -U postgres -d prod_snapshot_<date> -q < data/prod-dumps/<dump>.sql

# 2. export the attacks and fetch what the database does not keep
D=data/calibration/<date> && mkdir -p $D
for f in attacks misses league_weeks; do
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
  them the dev-tuned ones are used; pass the shipped ones so the reliability tuning and the stepRating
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
- The few-wars discount has two parts, both tuned on that replay with the same tie rule: among grid
  settings within 0.0005 of the best dev score, the slowest fade wins.
  - The attack part (`RATING.newcomerPenalty` / `newcomerFadeAttacks`) is tuned on attacks made.
  - The reliability part (`RELIABILITY`) is tuned on war slots (attacks made plus `misses.csv`).
- The league feature is the percentile weighted by the TH's league spread (`SPREAD` / `LEAGUE_SPREAD`),
  with TH18's own fitted correction, carried as the best weekly standing of the last 8 weeks.
  `model.py` builds those weeks from `players.json`'s league history, with each week booked to the TH
  held for most of that week's attacks. The app reads them from `ranked_league_weeks` (migration 050), which a sync step keeps
  from the same API.
- Ranked attacks are being collected in `ranked_attacks` (migration 049) for a future fit. Nothing
  here uses them yet.

## Caveats

- Kept weeks start 2026-09-28, so attacks before that still get an *imputed* league, which the model
  flags (2026-11-27: 4.1k of 7.5k usable attacks, nearly all July–September; October is covered).
  This keeps shrinking as the oldest attacks leave the data.
- The standard test period (from 2026-11-09 on the 2026-11-27 data) cannot score anything TH19: the base
  is fitted on data before it, which has no TH19. TH19 was checked separately, fitting on everything
  before 2026-11-23 and scoring that week.
- With one test period of about 30 wars, the rating's edge over base + league is consistent but not
  yet statistically confirmed. Re-run it as data grows.
- The ClashSpot counts are a snapshot (2026-11-27). A new TH release or a league rework shifts the
  percentiles — the TH19 release moved Legend III+ from the top 2.6% of TH18s to the top 0.19% — so
  refresh them along with the fit.
