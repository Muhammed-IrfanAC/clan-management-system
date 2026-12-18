'use client';

import { useCwlPlannerStore } from '@/lib/stores/cwlPlannerStore';
import { useGroupForecast } from './usePlan';
import { MATCHUP_COLOR, pct } from './labels';
import {
  clanOffence,
  defenceLabel,
  offenceLabel,
  type DefenceLabel,
  type OffenceLabel,
} from '@/lib/cwl/opponentForecast';
import { warOutcome } from '@/lib/cwl/groupForecast';

const th: React.CSSProperties = { textAlign: 'left', padding: '5px 8px', fontSize: '0.66rem', textTransform: 'uppercase', color: 'var(--color-muted)', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '5px 8px', fontSize: '0.82rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };
const right: React.CSSProperties = { ...td, textAlign: 'right' };

const OFFENCE_COLOR: Record<OffenceLabel, string> = { strong: 'var(--color-danger)', average: 'var(--color-text)', weak: 'var(--color-cta)' };
const DEFENCE_COLOR: Record<DefenceLabel, string> = { hard: 'var(--color-danger)', average: 'var(--color-text)', soft: 'var(--color-cta)' };

/** "TH19 ×14 · TH18 ×16", the three highest town halls, then how many bases are lower. */
function thMix(ths: number[]): string {
  const count = new Map<number, number>();
  for (const t of ths) count.set(t, (count.get(t) ?? 0) + 1);
  const sorted = [...count].sort((a, b) => b[0] - a[0]);
  const shown = sorted.slice(0, 3).map(([t, n]) => (n > 1 ? `TH${t} ×${n}` : `TH${t}`));
  const rest = sorted.slice(3).reduce((s, [, n]) => s + n, 0);
  return rest ? `${shown.join(' · ')} · ${rest} lower` : shown.join(' · ');
}

const stars = (n: number) => n.toFixed(0);

/**
 * The league group at a glance (opponentForecast.ts): the table so far, each clan's lineup, how well it
 * attacks and defends for its town halls, its missed attacks, our war against it — the result, or
 * the forecast from the current plan with the chance to win — and each clan's chance to go up or down.
 */
export default function OpponentsPanel() {
  const opponents = useCwlPlannerStore((s) => s.opponents);
  const forecast = useGroupForecast();
  if (!opponents || !forecast) return null;
  const { league } = opponents;

  return (
    <div className="card" style={{ padding: 'var(--space-md)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 'var(--space-sm)', marginBottom: 'var(--space-sm)' }}>
        <h3 style={{ fontSize: '1rem', margin: 0 }}>
          Group
          {league && (
            <span className="text-muted" style={{ fontWeight: 400 }}>
              {' '}· {league.name} · {league.promoted} up, {league.demoted} down
            </span>
          )}
        </h3>
        <span className="text-muted" style={{ fontSize: '0.75rem' }}>
          Offence and defence are measured against each clan&apos;s town halls, from every war of the group
        </span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={th}>#</th>
              <th style={th}>Clan</th>
              <th style={{ ...th, textAlign: 'right' }}>Stars</th>
              <th style={th}>W–L</th>
              <th style={th}>Lineup</th>
              <th style={th}>Offence</th>
              <th style={th}>Defence</th>
              <th style={{ ...th, textAlign: 'right' }}>Misses</th>
              <th style={th}>Us – them</th>
              <th style={{ ...th, textAlign: 'right' }}>Win</th>
              {league && <th style={{ ...th, textAlign: 'right' }}>Up</th>}
              {league && league.demoted > 0 && <th style={{ ...th, textAlign: 'right' }}>Down</th>}
            </tr>
          </thead>
          <tbody>
            {forecast.rows.map(({ clan, outlook, result, matchup }, i) => {
              const s = clan.standing;
              const off = offenceLabel(clanOffence(opponents, clan));
              const def = defenceLabel(opponents.model.defence[clan.tag] ?? 0);
              const ended = result?.state === 'warEnded';
              const won = ended && warOutcome({ stars: result.ourStars, destruction: result.ourDestruction }, { stars: result.theirStars, destruction: result.theirDestruction });
              return (
                <tr key={clan.tag} style={{ borderTop: '1px solid rgba(255,255,255,0.05)', fontWeight: clan.own ? 700 : undefined }}>
                  <td style={{ ...td, color: 'var(--color-muted)' }}>{i + 1}</td>
                  <td style={td}>{clan.name}</td>
                  <td style={right}>{s.stars + s.live}</td>
                  <td style={td}>
                    {s.wins}–{s.losses}
                    {s.ties > 0 && `–${s.ties}`}
                  </td>
                  <td style={{ ...td, fontSize: '0.75rem' }}>{thMix(clan.lineup.map((m) => m.th))}</td>
                  <td style={td}>
                    <span style={{ color: clan.own ? undefined : OFFENCE_COLOR[off] }}>{off}</span>
                    {clan.attacks > 0 && <span className="text-muted"> · {pct(clan.triples / clan.attacks)}</span>}
                  </td>
                  <td style={td}>
                    <span style={{ color: clan.own ? undefined : DEFENCE_COLOR[def] }}>{def}</span>
                    {clan.faced > 0 && <span className="text-muted"> · {pct(clan.conceded / clan.faced)}</span>}
                  </td>
                  <td style={right}>{clan.slots ? pct(clan.missed / clan.slots) : '–'}</td>
                  <td style={td}>
                    {ended ? (
                      <span style={{ color: won === 'win' ? 'var(--color-cta)' : won === 'loss' ? 'var(--color-danger)' : undefined }}>
                        {won === 'win' ? 'Won' : won === 'loss' ? 'Lost' : 'Tied'} {result.ourStars}–{result.theirStars}
                      </span>
                    ) : matchup ? (
                      <span>
                        {matchup.live && result && <span className="text-muted">{result.ourStars}–{result.theirStars} now → </span>}
                        {stars(matchup.ours)}–{stars(matchup.theirs)}
                        <span className="text-muted"> {matchup.live ? 'expected' : matchup.round ? `war ${matchup.round}` : 'not drawn'}</span>
                      </span>
                    ) : null}
                  </td>
                  <td style={{ ...right, color: matchup && !ended ? MATCHUP_COLOR[matchup.label] : undefined }}>{matchup && !ended ? pct(matchup.pWin) : ''}</td>
                  {league && <td style={right}>{outlook ? pct(outlook.promoted) : ''}</td>}
                  {league && league.demoted > 0 && <td style={right}>{outlook ? pct(outlook.demoted) : ''}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
