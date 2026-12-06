#!/usr/bin/env python3
"""Attack model — fit, time-split evaluation and export for src/lib/cwl/attackModel.ts.

Usage (see README.md for producing the inputs):
    python -I scripts/attack-model/model.py <dataDir> <clashspot th_by_league.json> [--export]

P(3★) per attack = logistic(base + rating).
  base    hit-up level, attacker TH, war type, cleanup, second attack, the Ranked league as a
          TH-relative percentile, and the base's strength: where it sits among the bases of its own TH
          and how far above the attacker's own map position it is. Fitted jointly with a static
          intercept per account, so the hit-up effects are not flattered by the best players being the
          ones who take hit-ups.
  rating  an online Bayesian logistic filter per account (mean + variance), predicting every attack
          BEFORE its result is seen — exactly what the app does. Ranked League attacks (ranked.csv)
          feed it too, at their own weight, measured against their league (the Ranked section).

Evaluation is strictly by time: the dev period (two weeks) tunes the rating settings with the base
fitted on everything before it; the test period (the last two ended weeks plus the current one) is
scored once, with the base fitted on everything before it. A random split would leak, since attacks
of one war would land on both sides. --export then refits on ALL attacks and prints the constants
for attackModel.ts plus the parity fixtures for attackModel.test.ts.
"""
import itertools
import json
import math
import sys

import numpy as np
import pandas as pd
from scipy.optimize import minimize
from sklearn.metrics import roc_auc_score

DIR, CLASHSPOT = sys.argv[1], sys.argv[2]
EXPORT = '--export' in sys.argv[3:]
TH19_LEAGUE = '--th19-league' in sys.argv[3:]  # fit TH19's own league increment (see design())
# How a TH19 BASE enters the fit (see design()): 'none' (default) = only through the attacker's TH and the
# hit-up step; 'up' = an extra cost for hitting UP into one; 'any' = a defender term for every attack on
# one, mirrors included. Re-test with the TH19 check below as TH19 bases mature.
DEFENDER_TH19 = next((a.split('=', 1)[1] for a in sys.argv[3:] if a.startswith('--defender-th19=')), 'none')
assert DEFENDER_TH19 in ('up', 'any', 'none'), DEFENDER_TH19
BASE_ID, WEEK, ANCHOR = 105000000, 7 * 24 * 3600, 1792386000  # Ranked weeks start Monday 05:00 UTC
sig = lambda z: 1 / (1 + np.exp(-z))

# The strength × hit-up table the planner used before this model, for comparison.
BANDS = {18: (34, 33), 17: (32, 31), 16: (31, 30), 15: (30, 29)}  # (strongFrom, mediumFrom)
TRIPLE = {'strong': [1, .95, .9, .75, .25], 'medium': [.95, .8, .6, .3, 0], 'weak': [.75, .5, .1, 0, 0]}


def strength(th, tier):
    b = BANDS.get(th)
    if not b or np.isnan(tier):
        return 'medium'
    return 'strong' if tier >= b[0] else 'medium' if tier >= b[1] else 'weak'


# ------------------------------------------------------------------ inputs
att = pd.read_csv(f'{DIR}/attacks.csv')
att['t'] = pd.to_datetime(att.first_seen_at, utc=True).map(lambda x: x.timestamp())
att['end'] = pd.to_datetime(att.end_time, utc=True).map(lambda x: x.timestamp())
players = {p['tag']: p for p in json.load(open(f'{DIR}/players.json'))}
logs = {w['tag']: [(pd.to_datetime(i['endTime'], format='%Y%m%dT%H%M%S.%fZ', utc=True).timestamp(), i.get('battleModifier') or 'none')
                   for i in (w['items'] or [])] for w in json.load(open(f'{DIR}/warlogs.json'))}
API_WEEKS = sorted({h['leagueSeasonId'] for p in players.values() for h in (p['history'] or [])})

# The weeks the app has kept (ranked_league_weeks, migration 050; export_league_weeks.sql) reach further
# back than the API's ~5 and cover accounts no longer active. Merged into each account's history; the
# API's own entry wins for a week both have (they are the same finished week).
try:
    _stored = pd.read_csv(f'{DIR}/league_weeks.csv')
except FileNotFoundError:
    _stored = None
    print('(no league_weeks.csv — league history is the API\'s ~5 weeks only; see README)')
if _stored is not None:
    for r in _stored.itertuples():
        p = players.setdefault(r.player_tag, {'tag': r.player_tag, 'history': [], 'currentTierId': None, 'currentTh': None, 'heroes': [], 'stored_only': True})
        hist = p['history'] = p['history'] or []
        if not any(h['leagueSeasonId'] == r.league_season_id for h in hist):
            hist.append({'leagueSeasonId': int(r.league_season_id), 'leagueTierId': int(r.league_tier_id)})
STORED_TH = {} if _stored is None else {(r.player_tag, int(r.league_season_id)): int(r.th_level) for r in _stored.itertuples() if not pd.isna(r.th_level)}
history_weeks = sorted({h['leagueSeasonId'] for p in players.values() for h in (p['history'] or [])})
WINDOW_START = history_weeks[0]
# The current week comes from the API (it serves every finished week up to the last reset).
CURRENT_WEEK = API_WEEKS[-1] + WEEK
FIRST_WEEK = {t: min(h['leagueSeasonId'] for h in p['history']) for t, p in players.items() if p['history']}
TEST_START = CURRENT_WEEK - 2 * WEEK
DEV_START = TEST_START - 2 * WEEK
day = lambda s: pd.Timestamp(s, unit='s').strftime('%Y-%m-%d')


def modifier(r):
    """Battle modifier: stored since migration 048, else matched from the clan's war log by end time."""
    if r.kind == 'cwl':
        return 'cwl'
    if isinstance(r.battle_modifier, str) and r.battle_modifier:
        return r.battle_modifier
    for end, mod in logs.get(r.clan_tag, []):
        if abs(end - r.end) <= 300:
            return mod
    return 'unknown'


def tier_at(r):
    """(tier ordinal, imputed): stored with the attack since migration 048, else the league history."""
    if not np.isnan(r.attacker_league_tier_id):
        return (r.attacker_league_tier_id - BASE_ID, False)
    p = players.get(r.attacker_tag)
    if not p:
        return (np.nan, True)
    hist = sorted(p['history'] or [], key=lambda h: h['leagueSeasonId'])
    cur = p['currentTierId'] - BASE_ID if p['currentTierId'] else np.nan
    week = ANCHOR + math.floor((r.t - ANCHOR) / WEEK) * WEEK
    if week >= CURRENT_WEEK:
        return (cur, False)
    # Older than THIS account's history reaches (each account's kept weeks start where it was first
    # read): the earliest known week stands in, flagged.
    if not hist or week < hist[0]['leagueSeasonId']:
        return ((hist[0]['leagueTierId'] - BASE_ID) if hist else cur, True)
    for h in hist:
        if h['leagueSeasonId'] == week:
            return (h['leagueTierId'] - BASE_ID, False)
    later = [h for h in hist if h['leagueSeasonId'] > week]  # a skipped week keeps its tier
    return ((later[0]['leagueTierId'] - BASE_ID) if later else cur, False)


# Base strength. A TH's bases are not alike: the game orders the map by war weight, so the top base of
# a TH block is its most developed. base_rank is the base's place among the opponent's bases of its own
# TH (+0.5 = the strongest, −0.5 = the weakest); map_gap is how far above the attacker's own place on
# the map the base sits, as a share of the map (0 in a mirror hit). Both from export_attacks.sql's
# position columns (attackModel.ts `warPositions` computes the same in the app).
if 'def_slot' in att.columns:
    # A base below a lower TH on the map plays as that TH (attackModel.ts `playedAsThs`): the game orders the
    # map by war weight, so a TH19 under a TH18 is a rushed base. Read as a plain TH19, such bases were
    # tripled 87% against 76% predicted (rolling held-out, 2026-12-06 local data, n 404); read as the lower
    # TH, 84%, and the windowed rating scored better in 4 of 5 two-week periods (0.3844 -> 0.3761).
    if 'def_eff_th' in att.columns:
        att['defender_th'] = np.fmin(att.defender_th, att.def_eff_th)
    else:
        print('(attacks.csv has no def_eff_th: bases are read at their own TH; re-export with export_attacks.sql)')
    att['base_rank'] = (0.5 - (att.def_in_th - 0.5) / att.def_n_th).fillna(0.0)
    att['map_gap'] = (att.att_slot / att.att_n - att.def_slot / att.def_n).fillna(0.0)
else:
    att['base_rank'] = att['map_gap'] = 0.0
    print('(attacks.csv has no map positions: base strength is not fitted; re-export with export_attacks.sql)')

# The player behind each account (player_accounts.person_id; an unlinked account is its own player).
# The newcomer discount counts a PLAYER's attacks, across all their accounts (see newcomer_offset).
if 'person' in att.columns:
    att['player'] = att.person.where(att.person.notna() & (att.person != ''), att.attacker_tag)
else:
    att['player'] = att.attacker_tag
    print('(attacks.csv has no person column: the newcomer discount counts per account; re-export with export_attacks.sql)')

att['mod'] = att.apply(modifier, axis=1)
tiers = [tier_at(r) for r in att.itertuples()]
att['tier'], att['imputed'] = [x[0] for x in tiers], [x[1] for x in tiers]

# A stand-in tier is read as a percentile at the TH it was OBSERVED at, then carried back to the
# older attack: an account that has since upgraded would otherwise have today's tier read at its old,
# lower TH, where the same tier is a far higher percentile (Electro 33 is the top 0.03% of TH16s),
# and every older miss would look like underperformance. The pre-window stand-in is the earliest
# history week, observed at the account's TH in its first attack from then on (the app's stand-in is
# today's tier at today's TH — the same rule).
_from_first = att[[t >= FIRST_WEEK.get(a, math.inf) for a, t in zip(att.attacker_tag, att.t)]]
first_in_window = _from_first.groupby('attacker_tag').attacker_th.first()
att['league_th'] = [first_in_window.get(r.attacker_tag, players.get(r.attacker_tag, {}).get('currentTh') or r.attacker_th)
                    if r.imputed and np.isnan(r.attacker_league_tier_id) else r.attacker_th for r in att.itertuples()]

def _load_counts(path):
    return {int(k): np.array(v, dtype=float) for k, v in json.load(open(path)).items()}


def _tier_sd(c):
    p = c / c.sum()
    t = np.arange(1, 37)
    mean = (t * p).sum()
    return math.sqrt(((t - mean) ** 2 * p).sum())


# League ERAS. A TH release moves the top of the old max TH up a level (TH19, 2026-11-16: Legend III+
# went from the top 2.6% of TH18s to the top 0.19%), so a tier is read against the population of its
# own time: `--previous <older.json>@<ISO time>` keeps the older ClashSpot snapshot for everything before
# that time, CLASHSPOT for everything from it. Without it, CLASHSPOT is used throughout.
_prev = next((a.split('=', 1)[1] if '=' in a else sys.argv[sys.argv.index(a) + 1] for a in sys.argv[3:] if a.startswith('--previous')), None)
ERAS = [(-math.inf, _load_counts(CLASHSPOT))]
if _prev:
    _path, _when = _prev.rsplit('@', 1)
    ERAS = [(-math.inf, _load_counts(_path)), (pd.Timestamp(_when).timestamp(), ERAS[0][1])]
cs = ERAS[-1][1]  # the current population
# The spread is in units of ONE fixed TH18 spread (the oldest snapshot's), so the league coefficient means
# the same thing in every era.
SPREAD_REF = _tier_sd(ERAS[0][1][18])
# The highest TH with its own ClashSpot counts; a higher TH (a release newer than the snapshot) reads its
# tiers on this one's — refresh the snapshot after a release (README).
MAX_TH = max(cs)
TOP_TH = int(max(att.attacker_th.max(), MAX_TH))
print(f'ClashSpot counts up to TH{MAX_TH} ({len(ERAS)} era(s)' + (f', switch {day(ERAS[1][0])}' if len(ERAS) > 1 else '') +
      f'); highest TH attacking: TH{int(att.attacker_th.max())}')
# The first sighting of each TH in our wars: no week before it can be booked to that TH (an account first
# read after an upgrade, with no war rows to book its older weeks by, would otherwise get today's TH).
TH_SEEN = att.groupby('attacker_th').t.min().to_dict()


def max_th_in_week(week):
    return max([th for th, t in TH_SEEN.items() if t < week + WEEK] or [0])


def era_counts(t):
    return [c for start, c in ERAS if t >= start][-1]


def league_pct(th, tier, t=math.inf):
    """−log10 of the share of players at this TH in this tier or above (0 = all, 1 = top 10%, 2 = top 1%)."""
    counts = era_counts(t)
    c = counts.get(int(min(max(th, 7), max(counts))))
    if c is None or np.isnan(tier) or tier < 1:
        return np.nan
    return min(3.5, -math.log10(max(c[int(min(tier, 36)) - 1:].sum() / c.sum(), 1e-6)))


# How spread out each TH's leagues are, relative to TH18. At TH9 nearly everyone sits in a few leagues
# (SD 1.15 tiers), so a few steps up is already the top 1%; at TH15–18 players spread over ~10 leagues.
# The percentile is weighted by this, so "top 1%" counts for less where it is cheap. On held-out weeks
# this beat the plain percentile, a standard score and "steps above the median" (2026-11-04 data).
SPREADS = [{th: _tier_sd(c) / SPREAD_REF for th, c in counts.items()} for _, counts in ERAS]
SPREAD = SPREADS[-1]


def league_strength(th, tier, t=math.inf):
    """The league feature: the percentile, weighted by the TH's league spread (mirrors leagueStrength in attackModel.ts)."""
    i = max(k for k, (start, _) in enumerate(ERAS) if t >= start)
    return league_pct(th, tier, t) * SPREADS[i][int(min(max(th, 7), max(ERAS[i][1])))]


att['lp'] = [league_strength(r.league_th, r.tier, r.t) for r in att.itertuples()]

# Heroes relative to the best of our accounts at the same TH — current profiles only, so used only
# when the attack was made at the account's current TH. (Tested; adds nothing. Kept for re-checks.)
hero_sum = {t: sum(h['level'] for h in p.get('heroes') or []) for t, p in players.items() if p.get('currentTh')}
best = {}
for t, s in hero_sum.items():
    best[players[t]['currentTh']] = max(best.get(players[t]['currentTh'], 0), s)
att['hero'] = [hero_sum[r.attacker_tag] / best[r.attacker_th]
               if r.attacker_tag in hero_sum and players[r.attacker_tag]['currentTh'] == r.attacker_th and best.get(r.attacker_th) else np.nan
               for r in att.itertuples()]

att = att.sort_values(['round_id', 'attack_order'])
att['nth'] = att.groupby(['round_id', 'attacker_tag']).cumcount()  # 1 = the account's second attack
att = att.sort_values('t', kind='stable').reset_index(drop=True)

keep = (att.label != 'dead') & att['mod'].isin(['none', 'cwl']) & ~att.tier.isna() & (att.tier > 0)
df = att[keep].copy().reset_index(drop=True)
df['y'] = (df.stars == 3).astype(float)
df['up'] = df.defender_th - df.attacker_th
y = df.y.values
print(f'attacks {len(att)} → usable {len(df)}  (dropped: dead {int((att.label == "dead").sum())}, '
      f'battle modifier/unknown {int((~att["mod"].isin(["none", "cwl"])).sum())}, no league or unranked)')
print(f'periods: fit before {day(DEV_START)} ({int((df.t < DEV_START).sum())}), dev {day(DEV_START)}–{day(TEST_START)} '
      f'({int(((df.t >= DEV_START) & (df.t < TEST_START)).sum())}), test from {day(TEST_START)} ({int((df.t >= TEST_START).sum())}); '
      f'league imputed on {int(df.imputed.sum())}')


# ------------------------------------------------------------------ model
def design(d, league=True, heroes=False):
    up, th = d.up.values, d.attacker_th.values
    cols = {
        'intercept': np.ones(len(d)),
        'up_down': up < 0, 'up_1': up == 1, 'up_2': up == 2, 'up_3': up == 3, 'up_4p': up >= 4,
        **{f'th_{k}': np.maximum(th, 11) == k for k in [11, 12, 13, 14, 15, 16]},
        # TH18 and up share th_18; TH19 adds th_19 ON TOP of it, so with little TH19 data the ridge
        # penalty shrinks a TH19 toward a TH18 (the nearest known case) rather than toward the TH17 reference.
        'th_18': th >= 18, 'th_19': th >= 19,
        'low_th_up2p': (th <= 14) & (up >= 2),
        'cwl': d.kind.values == 'cwl', 'cleanup': d.label.values == 'cleanup', 'second': d.nth.values >= 1,
        # Base strength (see the inputs above). Held out over five two-week periods on the 2026-11-27
        # data, the windowed log loss went 0.3941 -> 0.3882 (better in 4 of 5); either term alone gave
        # about two thirds of that. A hit-up cost specific to CWL was tried on top and added nothing.
        'base_rank': d.base_rank.values, 'map_gap': d.map_gap.values,
    }
    if league:
        lp = d.lp.values
        # TH18's own league correction: its leagues are squeezed between a high floor (defences carry a
        # TH18 up) and the Legend I ceiling, so the spread weight undersells them; the fit nearly doubles
        # the TH18 weight (0.47 -> 0.88), held-out neutral (2026-11-04 data).
        # TH19 (2026-11 release) shares it: its leagues are squeezed under the same ceiling, even more so.
        # Its own increment was tried on the 2026-11-27 data (138 TH19 attacks, 22 accounts) and drove
        # TH19's league weight to ≤ 0 — not identifiable yet. Re-test with TH19_LEAGUE once it has more wars.
        lth = d.league_th.values
        cols.update({'league': lp, 'league_x_up': lp * (up > 0), 'league_x_imputed': lp * d.imputed.values, 'imputed': d.imputed.values,
                     'league_x_th18': lp * (lth >= 18)})
        if TH19_LEAGUE:
            cols['league_x_th19'] = lp * (lth >= 19)
    if heroes:
        h = d.hero.values
        cols.update({'hero': np.nan_to_num(h - 0.9, nan=0.0), 'hero_missing': np.isnan(h)})
    # A TH19 BASE. th_19 belongs to the attacker, so by default a TH19 base is no harder to hit up into
    # than a TH18 one. Tested on the 2026-11-27 data and NOT adopted: fresh hits up into a TH19 tripled
    # 22 of 26 from TH18s (early TH19 bases are mostly TH18 defences), and on the TH19 check 'none' scored
    # 0.659 on hits up against 0.679 ('up') and 0.687 ('any'), 17 attacks. Expect that to change as TH19
    # bases max out.
    defender = th + up
    if DEFENDER_TH19 == 'up':
        cols['up_into_19'] = (up > 0) & (defender >= 19)
    elif DEFENDER_TH19 == 'any':
        cols['def_19'] = defender >= 19
    names = list(cols)
    return np.column_stack([np.asarray(cols[k], dtype=float) for k in names]), names


def fit(X, yy, groups, l2=1.0, v0=0.3):
    """MAP logistic fit, jointly with a random intercept per account (prior variance v0)."""
    k, P = X.shape[1], groups.max() + 1

    def f(w):
        beta, b = w[:k], w[k:]
        p = sig(X @ beta + b[groups])
        nll = -np.sum(yy * np.log(p + 1e-12) + (1 - yy) * np.log(1 - p + 1e-12))
        r = p - yy
        g = X.T @ r
        g[1:] += l2 * beta[1:]
        return nll + 0.5 * l2 * np.sum(beta[1:] ** 2) + 0.5 * np.sum(b ** 2) / v0, np.concatenate([g, np.bincount(groups, weights=r, minlength=P) + b / v0])

    return minimize(f, np.zeros(k + P), jac=True, method='L-BFGS-B', options={'maxiter': 2000}).x[:k]


# ------------------------------------------------------------------ league standing carried across weeks (and TH upgrades)
# A league tier carries over a TH upgrade but is far less rare at the higher TH (Legend III: top 0.08%
# of TH17s, top 11.5% of TH18s), and a league moves week to week. So the league feature of an attack is
# the BEST weekly standing of the CARRY_WEEKS weeks before it — each week read at the TH held that week
# — or the attack's own week if better (mirrors carriedStanding in attackModel.ts). Comparing weeks at
# different THs needs each TH's league weight, taken from a first fit without the carry. Held out on
# the 2026-11-04 data: dev 0.3462 -> 0.3431, test neutral.
CARRY_WEEKS = 8
ANCHOR_WEEK = lambda t: ANCHOR + math.floor((t - ANCHOR) / WEEK) * WEEK
_X0, _n0 = design(df, league=True)
_b0 = dict(zip(_n0, fit(_X0, y, pd.factorize(df.attacker_tag)[0])))
league_weight = lambda th: _b0['league'] + (_b0['league_x_th18'] if th >= 18 else 0) + (_b0.get('league_x_th19', 0) if th >= 19 else 0)
# The carry divides by these: a weight near zero would blow a carried standing up.
_weights = {th: league_weight(th) for th in range(7, TOP_TH + 1)}
assert min(_weights.values()) > 0.1, f'a league weight is near zero, the carry would blow up: {_weights}'
# Each week is booked to the TH held for most of it (the most common TH of its attacks, ties to the
# lower one): an upgrade late in a week would otherwise move a league earned at the old TH to the new.
_th_week = df.assign(week=df.t.map(ANCHOR_WEEK)).groupby(['attacker_tag', 'week']).attacker_th.agg(
    lambda ths: min(ths.value_counts().pipe(lambda c: c[c == c.max()]).index))
_weeks_by_tag = {}
for (tag, w), th in _th_week.items():
    _weeks_by_tag.setdefault(tag, []).append((w, th))
STANDINGS = {}  # tag -> [(week start, league part)]
for tag, p in players.items():
    known = sorted(_weeks_by_tag.get(tag, []))
    for h in sorted(p['history'] or [], key=lambda h: h['leagueSeasonId']):
        w, tier = h['leagueSeasonId'], h['leagueTierId'] - BASE_ID
        own = [th for ww, th in known if ww == w]  # the week's own TH, else the last one before it
        before = own or [th for ww, th in known if ww < w]
        th = before[-1] if before else min(STORED_TH.get((tag, w)) or p.get('currentTh') or 0, max_th_in_week(w))
        if th and tier > 0:
            STANDINGS.setdefault(tag, []).append((w, league_weight(th) * league_strength(th, tier, w)))


def carry_lp(frame):
    """The carried league feature for each row, as a value at the TH its league is read at (league_th)."""
    out = []
    for r in frame.itertuples():
        own = league_weight(r.league_th) * r.lp
        wk = ANCHOR_WEEK(r.t)
        best = max([part for w, part in STANDINGS.get(r.attacker_tag, []) if wk - CARRY_WEEKS * WEEK <= w < wk] + [own])
        out.append(best / league_weight(r.league_th))
    return np.array(out)


df['lp'] = carry_lp(df)


def newcomer_offset(n, newcomer):
    """The newcomer penalty after n attacks BY THE PLAYER, all linked accounts together:
    -size * exp(-n / fade) (mirrors newcomerOffset in attackModel.ts). A known player's new or
    seldom-used alt is not a newcomer: on the 2026-11-27 data, accounts with under 8 attacks in the
    window whose player had 15+ on other accounts tripled 83% against 73% predicted with a per-account
    count (n 65), while a player new to our wars tripled 75% against 82% without the discount."""
    size, fade = newcomer
    return -size * math.exp(-n / fade) if size else 0.0


def filter_step(state, i, d_cols, base_z, hp, newcomer):
    """One attack through the rating filter (mirrors stepRating in attackModel.ts)."""
    v0, q30, bump, w_reg = hp[:4]
    w_rank = hp[4] if len(hp) > 4 else 0.0  # a Ranked attack's weight (see the Ranked section below)
    tag, t, th, kind, yy, player = (c[i] for c in d_cols)
    m, v, n, lt, lth = state.get(tag, (0.0, v0, 0, None, None))
    known = state.get(('player', player), 0)  # attacks by this player so far, on any account
    if lt is not None:
        v = min(v0, v + q30 * (t - lt) / (30 * 86400))
        if th != lth:
            v = min(v0, v + bump)
    z = base_z[i] + m + newcomer_offset(known, newcomer)
    pred = sig(z / math.sqrt(1 + math.pi * v / 8))
    p0 = sig(z)
    w = 1.0 if kind == 'cwl' else w_rank if kind == 'ranked' else w_reg
    v_new = 1 / (1 / v + w * p0 * (1 - p0))
    state[tag] = (m + v_new * w * (yy - p0), v_new, n + 1, t, th)
    state[('player', player)] = known + 1
    return pred


def run_filter(d, base_z, v0, q30, bump, w_reg, w_rank=0.0, newcomer=(0.0, 1.0)):
    """Online rating per account over the whole history. Returns predictions made before each
    attack's result, and the final mean/variance per account."""
    cols = (d.attacker_tag.values, d.t.values, d.attacker_th.values, d.kind.values, d.y.values, d.player.values)
    state, preds = {}, np.empty(len(d))
    for i in range(len(d)):
        preds[i] = filter_step(state, i, cols, base_z, (v0, q30, bump, w_reg, w_rank), newcomer)
    accounts = {a: s for a, s in state.items() if not isinstance(a, tuple)}
    return preds, {a: s[0] for a, s in accounts.items()}, {a: s[1] for a, s in accounts.items()}


def run_windowed(base_z, start, end, hp, newcomer, window_days):
    """Predictions for [start, end) as the APP makes them: each day the rating is rebuilt from the
    attacks of the window before it (ratingLoad.ts recomputes on every load), then keeps learning
    through the day."""
    cols = (df.attacker_tag.values, df.t.values, df.attacker_th.values, df.kind.values, y, df.player.values)
    T = df.t.values
    preds = np.full(len(df), np.nan)
    for day0 in sorted({start + int((t - start) // 86400) * 86400 for t in T[(T >= start) & (T < end)]}):
        state = {}
        for i in np.where((T >= day0 - window_days * 86400) & (T < day0))[0]:
            filter_step(state, i, cols, base_z, hp, newcomer)
        for i in np.where((T >= day0) & (T < min(day0 + 86400, end)))[0]:
            preds[i] = filter_step(state, i, cols, base_z, hp, newcomer)
    return preds


def metrics(p, mask):
    yy, p = y[mask], np.clip(p[mask], 0.005, 0.995)
    bins = np.minimum((p * 10).astype(int), 9)
    ece = sum(abs(p[bins == b].mean() - yy[bins == b].mean()) * (bins == b).sum() for b in range(10) if (bins == b).any()) / len(yy)
    return {'logloss': -np.mean(yy * np.log(p) + (1 - yy) * np.log(1 - p)), 'brier': np.mean((p - yy) ** 2),
            'auc': roc_auc_score(yy, p) if 0 < yy.mean() < 1 else np.nan, 'ece': ece, 'n': int(mask.sum())}


def tables(train):
    """The old table, and the same strength × hit-up table re-fitted (shrunk toward the hit-up's rate)."""
    key = lambda r: (strength(r.attacker_th, r.tier), -1 if r.up < 0 else min(int(r.up), 4))
    keys = [key(r) for r in df.itertuples()]
    old = np.array([1.0 if u < 0 else TRIPLE[s][u] for s, u in keys])
    tk = [k for k, m in zip(keys, train) if m]
    ty = y[train]
    cell, hit = {}, {}
    for (s, u), v in zip(tk, ty):
        cell.setdefault((s, u), []).append(v)
        hit.setdefault(u, []).append(v)
    overall = ty.mean()
    def rate(s, u, prior=10):
        hu = hit.get(u, [])
        base = (sum(hu) + prior * overall) / (len(hu) + prior)
        c = cell.get((s, u), [])
        return (sum(c) + prior * base) / (len(c) + prior)
    return old, np.array([rate(s, u) for s, u in keys])


GRID = list(itertools.product([0.1, 0.2, 0.35, 0.6], [0.0, 0.05, 0.15], [0.0, 0.3, 0.6, 1.0], [0.15, 0.25, 0.5, 1.0]))
VARIANTS = {'base': (False, False), 'base + league': (True, False), 'base + league + heroes': (True, True)}


def period(start, end, settings=None):
    """Score every model on [start, end) with the base fitted on everything before `start`.
    Without `settings`, the rating settings are tuned on this period (dev); with them, applied (test)."""
    train = df.t.values < start
    mask = (df.t.values >= start) & (df.t.values < end)
    old, refit = tables(train)
    out = {'old strength table': (old, None), 'strength table re-fitted': (refit, None)}
    groups = pd.factorize(df.attacker_tag[train])[0]
    for name, (league, heroes) in VARIANTS.items():
        X, _ = design(df, league, heroes)
        z = X @ fit(X[train], y[train], groups)
        out[name] = (sig(z), None)
        if settings is None:
            best = min(((metrics(run_filter(df, z, *hp)[0], mask)['logloss'], hp) for hp in GRID), key=lambda x: x[0])[1]
        else:
            best = settings[name]
        out[f'{name} + rating'] = (run_filter(df, z, *best)[0], best)
    return out, mask


def report(title, out, mask):
    print(f'\n== {title}')
    print(f'{"model":<34} {"logloss":>8} {"brier":>7} {"AUC":>6} {"ECE":>6}   CWL only: {"logloss":>8} {"AUC":>6} {"n":>4}   rating settings')
    cwl = mask & (df.kind.values == 'cwl')
    for name, (p, hp) in out.items():
        m, c = metrics(p, mask), metrics(p, cwl)
        print(f'{name:<34} {m["logloss"]:8.4f} {m["brier"]:7.4f} {m["auc"]:6.3f} {m["ece"]:6.3f}   {c["logloss"]:18.4f} {c["auc"]:6.3f} {c["n"]:4d}   {hp or ""}')


dev, dev_mask = period(DEV_START, TEST_START)
report(f'DEV {day(DEV_START)} – {day(TEST_START)} (rating settings tuned here)', dev, dev_mask)
chosen = {name: dev[f'{name} + rating'][1] for name in VARIANTS}
test, test_mask = period(TEST_START, float('inf'), chosen)
report(f'TEST from {day(TEST_START)} (settings frozen from dev, scored once)', test, test_mask)
print('rating settings = (prior variance, drift per 30 days, TH-upgrade variance, regular-war weight)')

# ------------------------------------------------------------------ TH19 check
# The test period above cannot score anything TH19 (its base is fitted before the release), so TH19 is
# checked on its own: fit on everything before TH19_CHECK_START, score attacks from then on that involve
# a TH19 — by a TH19 (mirror or down) or onto one (a hit-up). Compare --defender-th19=up|any|none.
TH19_CHECK_START = ANCHOR + 5 * WEEK  # 2026-11-23 05:00 UTC, the second Ranked week after the release
_t19 = df.t.values < TH19_CHECK_START
_X19, _ = design(df, league=True)
_z19 = _X19 @ fit(_X19[_t19], y[_t19], pd.factorize(df.attacker_tag[_t19])[0])
_p19 = run_filter(df, _z19, *chosen['base + league'])[0]
_dth = df.attacker_th.values + df.up.values
_after = ~_t19
print(f'\n== TH19 check from {day(TH19_CHECK_START)} (fitted before it; --defender-th19={DEFENDER_TH19}), base + league + rating')
for _name, _m in [('every attack involving a TH19', _after & ((df.attacker_th.values >= 19) | (_dth >= 19))),
                  ('  TH19 at mirror', _after & (df.attacker_th.values >= 19) & (_dth >= 19)),
                  ('  hit up into a TH19', _after & (df.attacker_th.values < 19) & (_dth >= 19)),
                  ('  TH19 hitting down', _after & (df.attacker_th.values >= 19) & (_dth < 19))]:
    if _m.any():
        _mm = metrics(_p19, _m)
        print(f'{_name:<32} log loss {_mm["logloss"]:.4f}  predicted {_p19[_m].mean():.2f} vs tripled {y[_m].mean():.2f}  n {_mm["n"]}')

# ------------------------------------------------------------------ the app's rating: 60-day window + newcomer penalty
# The app rebuilds each rating from the last RATING_WINDOW_DAYS of attacks on every load, and an
# account new to our wars underperforms its TH + league in its first attacks (77% vs 83% predicted
# over the first five, z = -2.9 on the 2026-11-04 data). The penalty, -size * exp(-n / fade) on the
# logit after n attacks in the window, is tuned on dev: among settings within NEWCOMER_TOLERANCE of
# the best dev score, the SLOWEST fade wins (then the best score) — the surface is flat there, and a
# slower fade also covers the smaller lag that continues past the first few attacks.
RATING_WINDOW_DAYS = 60
NEWCOMER_GRID = list(itertools.product([0.2, 0.4, 0.6, 0.8, 1.0], [1.5, 2, 3, 4, 6, 10]))
NEWCOMER_TOLERANCE = 0.0005



def _setting(flag):
    """`--flag=a,b,…` as a tuple of floats, or None."""
    v = next((a.split('=', 1)[1] for a in sys.argv[3:] if a.startswith(flag + '=')), None)
    return tuple(float(x) for x in v.split(',')) if v else None


# The filter settings the APP ships, when they are not the dev-tuned ones: `--rating=prior,drift,bump,w_reg`
# and `--newcomer=size,fade`. The 2026-11-27 refit ships --rating=0.4,0,0.3,1 --newcomer=0.6,4: the dev
# grid's pick (0.6, 0.05, 0, 1) was no better held out, while a 60-day-window grid over prior × regular-war
# weight preferred w_reg 1 at every prior and prior 0.4 on both periods (dev 0.4139 → 0.4117, test
# 0.4363 → 0.4339 vs 0.2 / 0.5). The newcomer tuning and the export then use exactly these.
HP_APP = _setting('--rating') or chosen['base + league']
Xw, _ = design(df, league=True)
z_dev = Xw @ fit(Xw[df.t.values < DEV_START], y[df.t.values < DEV_START], pd.factorize(df.attacker_tag[df.t.values < DEV_START])[0])
z_test = Xw @ fit(Xw[df.t.values < TEST_START], y[df.t.values < TEST_START], pd.factorize(df.attacker_tag[df.t.values < TEST_START])[0])
dev_scores = {nc: metrics(run_windowed(z_dev, DEV_START, TEST_START, HP_APP, nc, RATING_WINDOW_DAYS), dev_mask)['logloss'] for nc in [(0.0, 1.0)] + NEWCOMER_GRID}
best_dev = min(dev_scores.values())
NEWCOMER = max((nc for nc in NEWCOMER_GRID if dev_scores[nc] <= best_dev + NEWCOMER_TOLERANCE), key=lambda nc: (nc[1], -dev_scores[nc]))
if _setting('--newcomer'):
    NEWCOMER = _setting('--newcomer')
    if NEWCOMER not in dev_scores:
        dev_scores[NEWCOMER] = metrics(run_windowed(z_dev, DEV_START, TEST_START, HP_APP, NEWCOMER, RATING_WINDOW_DAYS), dev_mask)['logloss']
p_none = run_windowed(z_test, TEST_START, float('inf'), HP_APP, (0.0, 1.0), RATING_WINDOW_DAYS)
p_new = run_windowed(z_test, TEST_START, float('inf'), HP_APP, NEWCOMER, RATING_WINDOW_DAYS)
print(f'\n== the app\'s rating ({RATING_WINDOW_DAYS}-day window), newcomer penalty size {NEWCOMER[0]} fading over {NEWCOMER[1]} attacks')
print(f'  dev  log loss: no penalty {dev_scores[(0.0, 1.0)]:.4f}, with {dev_scores[NEWCOMER]:.4f} (best on the grid {best_dev:.4f})')
print(f'  test log loss: no penalty {metrics(p_none, test_mask)["logloss"]:.4f}, with {metrics(p_new, test_mask)["logloss"]:.4f}')
print('  penalty by attacks so far: ' + ', '.join(f'{n}: {newcomer_offset(n, NEWCOMER):+.2f}' for n in [0, 3, 5, 10, 20]))

# ------------------------------------------------------------------ Ranked attacks as rating evidence
# Ranked attacks (ranked_attacks, migration 049; export_ranked.sql) outnumber war attacks, and a test on
# the 2026-12-06 local data found that how an account does in Ranked, measured against its league,
# predicts its later WAR attacks beyond the war rating. Here they enter the rating filter like a regular
# war attack, with their own weight (the fifth rating setting, w_rank), and are never scored: the
# question is only whether they make the WAR predictions better.
#
# A Ranked attack's expectation is the war model's base (fitted on war attacks only, so its league term
# still measures the attacker alone) plus Ranked's own terms, fitted with that base as an offset:
#   - a level per league tier. In Ranked the opponent comes from the attacker's own league, and from
#     Legend III up the game also weakens the attacker's heroes and troops, more in each Legend league;
#     a level per tier puts all of that on the league, so a player is not marked down for playing there;
#   - a hit-up adjustment on top of the war model's hit-up steps.
# Only attacks before each period are used to fit them, like the base itself.
try:
    rk = pd.read_csv(f'{DIR}/ranked.csv')
except FileNotFoundError:
    rk = None
    print('\n(no ranked.csv — Ranked section skipped; see README)')
if rk is not None:
    rk['t'] = pd.to_datetime(rk.battle_at, utc=True).map(lambda x: x.timestamp())
    rk = rk.assign(kind='ranked', label='fresh', nth=0, base_rank=0.0, map_gap=0.0,
                   attacker_league_tier_id=rk.attacker_league_tier_id.astype(float))
    rk['player'] = rk.person.where(rk.person.notna() & (rk.person != ''), rk.attacker_tag)
    _rt = [tier_at(r) for r in rk.itertuples()]
    rk['tier'], rk['imputed'] = [x[0] for x in _rt], [x[1] for x in _rt]
    # Only attacks whose week's league is known: a stand-in tier would say nothing about the opponents.
    rk = rk[~rk.imputed.astype(bool) & rk.tier.notna() & (rk.tier > 0)].sort_values('t', kind='stable').reset_index(drop=True)
    rk['league_th'] = rk.attacker_th
    rk['up'] = rk.defender_th - rk.attacker_th
    rk['lp'] = [league_strength(r.league_th, r.tier, r.t) for r in rk.itertuples()]
    rk['lp'] = carry_lp(rk)
    rk['y'] = (rk.stars == 3).astype(float)

    RANK_BANDS = [('Dragon 28-', 1, 28), ('Dragon 29', 29, 29), ('Dragon 30', 30, 30), ('Electro 31', 31, 31), ('Electro 32', 32, 32),
                  ('Electro 33', 33, 33), ('Legend III', 34, 34), ('Legend II', 35, 35), ('Legend I', 36, 36)]

    def rank_design(d):
        """Ranked's own terms: one level per league band (no shared intercept) and a hit-up adjustment."""
        tier, up = d.tier.values, d.up.values
        cols = {f'rank {name}': (tier >= lo) & (tier <= hi) for name, lo, hi in RANK_BANDS}
        cols.update({'rank hit down': up < 0, 'rank up 1': up == 1, 'rank up 2+': up >= 2})
        return np.column_stack([np.asarray(v, dtype=float) for v in cols.values()]), list(cols)

    def fit_offset(X, yy, groups, offset, l2=0.01, v0=0.3):
        """MAP logistic fit on top of a fixed offset, with a random intercept per account (as fit())."""
        k, P = X.shape[1], groups.max() + 1

        def f(w):
            beta, b = w[:k], w[k:]
            z = offset + X @ beta + b[groups]
            nll = np.sum(np.logaddexp(0, z) - yy * z)
            r = sig(z) - yy
            return nll + 0.5 * l2 * np.sum(beta ** 2) + 0.5 * np.sum(b ** 2) / v0, np.concatenate([X.T @ r + l2 * beta, np.bincount(groups, weights=r, minlength=P) + b / v0])

        return minimize(f, np.zeros(k + P), jac=True, method='L-BFGS-B', options={'maxiter': 3000}).x[:k]

    _XR, _ = design(rk, league=True)
    _RR, rank_names = rank_design(rk)

    def ranked_z(before):
        """Each Ranked attack's logit: the war base fitted before `before`, plus Ranked's terms fitted on the
        Ranked attacks before it."""
        train = df.t.values < before
        beta = fit(Xw[train], y[train], pd.factorize(df.attacker_tag[train])[0])
        z0 = _XR @ beta
        rtrain = rk.t.values < before
        gamma = fit_offset(_RR[rtrain], rk.y.values[rtrain], pd.factorize(rk.attacker_tag[rtrain])[0], z0[rtrain])
        return z0 + _RR @ gamma, gamma

    def run_windowed_ranked(z_war, z_rank, start, end, hp, newcomer, window_days):
        """run_windowed with the Ranked attacks merged into each account's history (weight hp[4]).
        Predictions are made, and returned, for the war attacks only."""
        tags = np.concatenate([df.attacker_tag.values, rk.attacker_tag.values])
        T = np.concatenate([df.t.values, rk.t.values])
        order = np.argsort(T, kind='stable')  # war attacks first on a tie
        cols = tuple(np.concatenate(pair)[order] for pair in [
            (df.attacker_tag.values, rk.attacker_tag.values), (df.t.values, rk.t.values), (df.attacker_th.values, rk.attacker_th.values),
            (df.kind.values, rk.kind.values), (y, rk.y.values), (df.player.values, rk.player.values)])
        z = np.concatenate([z_war, z_rank])[order]
        war_index = np.concatenate([np.arange(len(df)), np.full(len(rk), -1)])[order]
        Tm = T[order]
        use = (war_index >= 0) | (hp[4] > 0 if len(hp) > 4 else False)  # weight 0 = exactly the war-only rating
        preds = np.full(len(df), np.nan)
        for day0 in sorted({start + int((t - start) // 86400) * 86400 for t in df.t.values[(df.t.values >= start) & (df.t.values < end)]}):
            state = {}
            for i in np.where(use & (Tm >= day0 - window_days * 86400) & (Tm < day0))[0]:
                filter_step(state, i, cols, z, hp, newcomer)
            for i in np.where(use & (Tm >= day0) & (Tm < min(day0 + 86400, end)))[0]:
                p = filter_step(state, i, cols, z, hp, newcomer)
                if war_index[i] >= 0:
                    preds[war_index[i]] = p
        return preds

    zr_dev, _ = ranked_z(DEV_START)
    zr_test, gamma_test = ranked_z(TEST_START)
    print(f'\n== Ranked attacks as rating evidence: {len(rk)} Ranked attacks with a known league '
          f'({int((rk.t < DEV_START).sum())} before dev, {int((rk.t < TEST_START).sum())} before test)')
    print('  Ranked terms on top of the war model (log-odds, fitted before the test period):')
    _counts = _RR[rk.t.values < TEST_START].sum(axis=0)
    print('   ' + '   '.join(f'{n[5:]} {g:+.2f} (n {int(c)})' for n, g, c in zip(rank_names, gamma_test, _counts)))
    W_RANK_GRID = [0.0, 0.1, 0.2, 0.35, 0.5, 0.75, 1.0]
    cwl_test = test_mask & (df.kind.values == 'cwl')
    cwl_dev = dev_mask & (df.kind.values == 'cwl')
    rank_dev, rank_test = {}, {}
    for w in W_RANK_GRID:
        hp = tuple(HP_APP[:4]) + (w,)
        pd_, pt_ = (run_windowed_ranked(z_dev, zr_dev, DEV_START, TEST_START, hp, NEWCOMER, RATING_WINDOW_DAYS),
                    run_windowed_ranked(z_test, zr_test, TEST_START, float('inf'), hp, NEWCOMER, RATING_WINDOW_DAYS))
        rank_dev[w], rank_test[w] = metrics(pd_, dev_mask)['logloss'], metrics(pt_, test_mask)['logloss']
        print(f'  Ranked weight {w:<5} dev {rank_dev[w]:.4f} (CWL {metrics(pd_, cwl_dev)["logloss"]:.4f})   '
              f'test {rank_test[w]:.4f} (CWL {metrics(pt_, cwl_test)["logloss"]:.4f}, AUC {metrics(pt_, test_mask)["auc"]:.3f})')
    W_RANK = min(W_RANK_GRID, key=lambda w: rank_dev[w])
    print(f'  chosen on dev: weight {W_RANK}; test {rank_test[0.0]:.4f} without Ranked -> {rank_test[W_RANK]:.4f} with')

# ------------------------------------------------------------------ reliability check: is a planned attack made at all?
# Everything above scores attacks that were MADE. A planned slot can also be missed, so the miss rate is
# reported here, by how many attacks the account has in the rating window. NO discount is fitted from it.
# One was (-1.0 * exp(-n / 45) on the logit, retired 2026-12-03): it had been tuned on every unused
# attack, and 680 of those 741 were unused attacks in regular wars that had already ended 100%. On real
# misses (misses.csv from export_misses.sql, which leaves those wars out) it scored worse than no
# discount at all (CWL slot log loss 0.488 -> 0.514), and a flat rate or the account's own miss record
# did no better than nothing: real misses are rare (about 2% of CWL slots) and too few to learn from.
# Accounts with under six attacks in the window miss a little more, and the newcomer discount already
# marks those down. Re-test when a season shows otherwise.
try:
    ms = pd.read_csv(f'{DIR}/misses.csv')
except FileNotFoundError:
    ms = None
    print('\n(no misses.csv — reliability check skipped; see README)')
if ms is not None:
    ms['t'] = pd.to_datetime(ms.end_time, utc=True).map(lambda x: x.timestamp())
    made = att[att.kind == 'cwl'][['attacker_tag', 't']].rename(columns={'attacker_tag': 'tag'}).assign(missed=0)
    cwl_slots = pd.concat([made, ms[ms.kind == 'cwl'][['player_tag', 't']].rename(columns={'player_tag': 'tag'}).assign(missed=1)], ignore_index=True)
    usable = {tag: np.sort(g.t.values) for tag, g in df.groupby('attacker_tag')}
    empty = np.array([])
    # Only slots with a full rating window behind them: earlier ones read as "few attacks" for everybody.
    cwl_slots = cwl_slots[cwl_slots.t >= att.t.min() + RATING_WINDOW_DAYS * 86400].reset_index(drop=True)
    cwl_slots['n'] = [int(np.searchsorted(usable.get(r.tag, empty), r.t) - np.searchsorted(usable.get(r.tag, empty), r.t - RATING_WINDOW_DAYS * 86400))
                      for r in cwl_slots.itertuples()]
    print(f'\n== reliability check: {int(cwl_slots.missed.sum())} of {len(cwl_slots)} CWL slots missed ({cwl_slots.missed.mean():.1%}); '
          f'{int(ms[ms.kind == "regular"].missed.sum())} attacks missed in regular wars that did not end 100%')
    print('  CWL miss rate by attacks in the rating window: ' + ', '.join(
        f'{lo}–{hi if hi < 999 else "…"}: {cwl_slots.missed[(cwl_slots.n >= lo) & (cwl_slots.n <= hi)].mean():.1%} (n {int(((cwl_slots.n >= lo) & (cwl_slots.n <= hi)).sum())})'
        for lo, hi in [(0, 5), (6, 19), (20, 39), (40, 999)]))

if EXPORT:
    HP = HP_APP  # the shipped settings (--rating), else the dev-tuned ones
    X, names = design(df, league=True)
    beta = fit(X, y, pd.factorize(df.attacker_tag)[0])
    fails = df[df.stars < 3]
    fail = lambda m: round(float(fails.stars[m].mean()), 3)
    c = dict(zip(names, (round(float(b), 4) for b in beta)))

    # The unknown-league stand-in: a typical ACCOUNT active in the last six weeks, not a typical attack.
    last = df.groupby('attacker_tag').agg(lp=('lp', 'last'), t=('t', 'last'))
    unknown = round(float(last[last.t >= df.t.max() - 42 * 86400].lp.median()), 3)

    def fixture(ath, dth, tier, cwl, cleanup=False, second=False, imputed=False, base_rank=0.0, map_gap=0.0):
        d = pd.DataFrame([{'up': dth - ath, 'attacker_th': ath, 'kind': 'cwl' if cwl else 'regular', 'label': 'cleanup' if cleanup else 'fresh',
                           'nth': int(second), 'lp': league_strength(ath, tier), 'imputed': imputed, 'league_th': ath,
                           'base_rank': base_rank, 'map_gap': map_gap}])
        return round(float((design(d)[0] @ beta)[0]), 4)

    print(f'\n== export: fitted on {len(df)} attacks, {day(df.t.min())} – {day(df.t.max())}; paste into src/lib/cwl/attackModel.ts')
    print(f"""export const COEFFICIENTS = {{
  intercept: {c['intercept']},
  upDown: {c['up_down']},
  up1: {c['up_1']},
  up2: {c['up_2']},
  up3: {c['up_3']},
  up4Plus: {c['up_4p']},
  th: {{ 11: {c['th_11']}, 12: {c['th_12']}, 13: {c['th_13']}, 14: {c['th_14']}, 15: {c['th_15']}, 16: {c['th_16']}, 17: 0, 18: {c['th_18']}, 19: {round(c['th_18'] + c['th_19'], 4)} }} as Record<number, number>,
  lowThUp2Plus: {c['low_th_up2p']},
  cwl: {c['cwl']},
  cleanup: {c['cleanup']},
  secondAttack: {c['second']},
  league: {c['league']},
  leagueTh18: {c['league_x_th18']},
  leagueTh19: {c.get('league_x_th19', 0)},
  leagueOnHitUp: {c['league_x_up']},
  leagueImputed: {c['league_x_imputed']},
  imputed: {c['imputed']},
  baseRank: {c['base_rank']},
  mapGap: {c['map_gap']},
}} as const;
RATING = {{ priorVariance: {HP[0]}, driftPer30Days: {HP[1]}, thUpgradeVariance: {HP[2]}, regularWarWeight: {HP[3]}, newcomerPenalty: {NEWCOMER[0]}, newcomerFadeAttacks: {NEWCOMER[1]} }}
FAIL_STARS = {{ upToTwo: {fail(fails.up <= 2)}, threeOrMore: {fail(fails.up >= 3)} }}
UNKNOWN_LEAGUE_STRENGTH = {unknown}""")
    if rk is not None:
        # Ranked's own terms, fitted on every Ranked attack on top of the base just exported. A league
        # band without attacks takes the band below it: the Legend leagues only get harder.
        _, gamma_all = ranked_z(float('inf'))
        rg = dict(zip(rank_names, (round(float(x), 4) for x in gamma_all)))
        n_band = dict(zip(rank_names, _RR.sum(axis=0)))
        level_vals, prev = [], 0.0
        for name, lo, hi in RANK_BANDS:
            v = rg[f'rank {name}'] if n_band[f'rank {name}'] > 0 else prev
            level_vals.append((lo, hi, v))
            prev = v
        levels = [f'[{lo}, {hi}, {v}]' for lo, hi, v in level_vals]
        print(f"""export const RANKED = {{
  weight: {W_RANK},
  levels: [{', '.join(levels)}] as const, // [from tier, to tier, logit] per league band
  hitDown: {rg['rank hit down']},
  up1: {rg['rank up 1']},
  up2Plus: {rg['rank up 2+']},
}} as const;""")
    print('\nparity fixtures for attackModel.test.ts (baseLogit):')
    for args in [(17, 17, 32, True), (15, 17, 29, True), (18, 17, 34, True), (12, 15, 20, False, True, True), (16, 17, 31, False, False, False, True), (10, 14, 12, True), (19, 19, 34, True), (19, 18, 35, False),
                 (18, 18, 33, True, False, False, False, 0.45, 0.0), (17, 18, 32, False, False, True, False, -0.3, 0.25)]:
        print(f'  {args} → {fixture(*args)}')

    # the rating filter on a fixed synthetic history (base logits given), for stepRating parity
    hist = pd.DataFrame({'attacker_tag': ['#X'] * 5, 't': [0.0, 86400.0, 5 * 86400.0, 6 * 86400.0, 40 * 86400.0], 'player': ['p'] * 5,
                         'attacker_th': [16, 16, 16, 17, 17], 'kind': ['regular', 'regular', 'cwl', 'cwl', 'cwl'], 'y': [1.0, 0.0, 1.0, 1.0, 0.0]})
    preds, mu, var = run_filter(hist, np.array([1.2, 0.4, 1.8, 0.9, 1.5]), *HP, newcomer=NEWCOMER)
    print(f'parity fixture (stepRating): predicted {[float(p) for p in preds]}, mean {mu["#X"]}, variance {var["#X"]}')
    # the same history with the player's ALT attacking in between: the alt's attacks count towards #X's newcomer discount
    alt = pd.DataFrame({'attacker_tag': ['#Y'] * 3, 't': [3600.0, 2 * 86400.0, 3 * 86400.0], 'player': ['p'] * 3,
                        'attacker_th': [15, 15, 15], 'kind': ['regular', 'cwl', 'cwl'], 'y': [1.0, 1.0, 0.0]})
    both = pd.concat([hist.assign(z=[1.2, 0.4, 1.8, 0.9, 1.5]), alt.assign(z=[0.7, 1.1, 0.2])]).sort_values('t', kind='stable').reset_index(drop=True)
    preds, mu, var = run_filter(both, both.z.values, *HP, newcomer=NEWCOMER)
    print(f'parity fixture (rateAccounts, two accounts of one player): mean #X {mu["#X"]}, variance #X {var["#X"]}, mean #Y {mu["#Y"]}, variance #Y {var["#Y"]}')
    if rk is not None:
        # Ranked: rankedLogit parity, and the filter on the synthetic history with Ranked attacks in it
        def rank_fixture(ath, dth, tier):
            d = pd.DataFrame([{'up': dth - ath, 'attacker_th': ath, 'kind': 'ranked', 'label': 'fresh', 'nth': 0, 'lp': league_strength(ath, tier),
                               'imputed': False, 'league_th': ath, 'base_rank': 0.0, 'map_gap': 0.0, 'tier': tier}])
            level = next(v for lo, hi, v in level_vals if lo <= tier <= hi)
            r = rank_design(d)[0][0]
            return round(float((design(d)[0] @ beta)[0] + level + r[len(RANK_BANDS):] @ gamma_all[len(RANK_BANDS):]), 4)
        print('parity fixtures for attackModel.test.ts (rankedLogit):')
        for args in [(17, 18, 32), (19, 19, 35), (18, 17, 34), (16, 16, 29), (19, 19, 36)]:
            print(f'  {args} → {rank_fixture(*args)}')
        hist_r = hist.assign(kind=['regular', 'ranked', 'cwl', 'ranked', 'cwl'])
        preds, mu, var = run_filter(hist_r, np.array([1.2, 0.4, 1.8, 0.9, 1.5]), *HP, W_RANK, newcomer=NEWCOMER)
        print(f'parity fixture (stepRating with Ranked attacks): predicted {[float(p) for p in preds]}, mean {mu["#X"]}, variance {var["#X"]}')
