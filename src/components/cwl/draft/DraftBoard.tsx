'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Copy, Pin, PinOff, RotateCcw, X } from 'lucide-react';
import { useCwlDraftStore, type CrossScope } from '@/lib/stores/cwlDraftStore';
import { draft, miniStartIndex, planClans, type DraftClanResult, type NotPicked } from '@/lib/cwl/draft';
import type { DraftAccountView } from '@/lib/cwl/draftLoad';
import { tierLabel } from '@/lib/cwl/leagues';
import { pct, TIER_COLOR } from '@/components/strength/tiers';

const th: React.CSSProperties = { textAlign: 'left', padding: '6px 8px', fontSize: '0.64rem', textTransform: 'uppercase', color: 'var(--color-muted)', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '5px 8px', fontSize: '0.82rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };

/**
 * The draft, clan by clan in priority order: each clan's picks (lineup, then bench), whoever no clan
 * had room for, and who is crossed out. Recomputed from the store on every change, so crossing someone
 * out moves the next best up and shifts the spill into the clans below at once. Crossing out in a main
 * clan sends the account to the mini clans; crossing out in a mini clan takes it out of CWL.
 */
export default function DraftBoard() {
  const data = useCwlDraftStore((s) => s.data);
  const crossed = useCwlDraftStore((s) => s.crossed);
  const notMain = useCwlDraftStore((s) => s.notMain);
  const forced = useCwlDraftStore((s) => s.forced);
  const sizes = useCwlDraftStore((s) => s.sizes);
  const opponentsFrom = useCwlDraftStore((s) => s.opponentsFrom);
  const miniFrom = useCwlDraftStore((s) => s.miniFrom);
  const setMiniFrom = useCwlDraftStore((s) => s.setMiniFrom);

  const plan = useMemo(() => {
    if (!data) return null;
    const settings = { sizes, opponentsFrom, miniFrom };
    const clans = planClans(data.clans, settings, data.mixes, data.upgradeShares, data.maxTh);
    const miniStart = miniStartIndex(clans, settings);
    return { miniStart, result: draft(clans, data.accounts, { out: crossed, notMain, miniFrom: miniStart, forced }) };
  }, [data, crossed, notMain, forced, sizes, opponentsFrom, miniFrom]);

  if (!data || !plan) return null;
  const { miniStart, result } = plan;
  const clanName = new Map(data.clans.map((c) => [c.clanId, c.name] as const));
  const mainNames = data.clans.slice(0, miniStart).map((c) => c.name).join(' / ') || 'the main clans';
  const keptOut = data.accounts.filter((a) => notMain.has(a.playerTag) && !crossed.has(a.playerTag));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' }}>
      <div className="text-muted" style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <label>
          Mini clans start at{' '}
          <select className="input" value={data.clans[miniStart]?.clanId ?? ''} onChange={(e) => setMiniFrom(e.target.value)} style={{ width: 'auto', padding: '4px 8px', display: 'inline-block' }}>
            {data.clans.slice(1).map((c) => <option key={c.clanId} value={c.clanId}>{c.name}</option>)}
            <option value="">no mini clans</option>
          </select>
        </label>
        <span>✕ in {mainNames} moves a player to the mini clans; ✕ in a mini clan takes them out of CWL. The pin forces a player not picked into that clan&apos;s lineup; Move… puts any player into any clan.</span>
      </div>
      {result.clans.map((r, i) => (
        <ClanSection key={r.clan.clanId} result={r} clanName={clanName} scope={i < miniStart ? 'main' : 'season'} notMain={notMain} />
      ))}
      {result.unplaced.length > 0 && <SideList title="Not placed — every clan is full" accounts={result.unplaced} clanName={clanName} notMain={notMain} />}
      {keptOut.length > 0 && <SideList title={`Crossed out of ${mainNames} — can still play in the mini clans`} accounts={keptOut} clanName={clanName} notMain={notMain} undo="main" />}
      <SideList title="Crossed out — out of CWL this season" accounts={result.out} clanName={clanName} notMain={notMain} undo="season" />
      <SideList title="Opted out of war in game — not drafted unless forced in (Move…)" accounts={result.optedOut} clanName={clanName} notMain={notMain} movable />
    </div>
  );
}

function ClanSection({ result, clanName, scope, notMain }: {
  result: DraftClanResult<DraftAccountView>; clanName: Map<string, string>; scope: CrossScope; notMain: ReadonlySet<string>;
}) {
  const { clan, picks, notPicked, poolSize, expected, steady } = result;
  const [showNotPicked, setShowNotPicked] = useState(true);
  const { clanId, name, warSize } = clan;
  const size = useCwlDraftStore((s) => s.sizes[clanId] ?? 0);
  const setSize = useCwlDraftStore((s) => s.setSize);
  const setToast = useCwlDraftStore((s) => s.setToast);
  const data = useCwlDraftStore((s) => s.data);
  const mixes = data?.mixes ?? {};
  const from = useCwlDraftStore((s) => s.opponentsFrom[clanId] ?? (s.data?.mixes[clanId] ? clanId : ''));
  const setOpponentsFrom = useCwlDraftStore((s) => s.setOpponentsFrom);
  const byValue = Boolean(clan.opponents?.length);

  const copy = async () => {
    const lines = [`${name} — ${picks.length} players`];
    picks.forEach((p) => {
      if (p.position === warSize + 1) lines.push('— bench —');
      const a = p.account;
      const marks = [p.forced && 'forced in', a.optedOut && 'opted out in game', notMain.has(a.playerTag) && 'mini only', a.banned && 'CWL ban', a.elder && 'elder', a.activeStrikes > 0 && `${a.activeStrikes} strike${a.activeStrikes > 1 ? 's' : ''}`, !a.personId && 'unlinked', !a.inFamily && 'away', p.movedDown && `from ${clanName.get(a.homeClanId ?? '') ?? 'outside'}`].filter(Boolean);
      const exp = p.expected != null ? `, ${p.expected.toFixed(2)}★` : '';
      lines.push(`${p.position}. ${a.name} (TH${a.thLevel}, ${a.tier ?? 'unranked'}${exp})${marks.length ? ` — ${marks.join(', ')}` : ''}`);
    });
    if (notPicked.length) lines.push('— not picked —');
    for (const n of notPicked) lines.push(`${n.account.name} (TH${n.account.thLevel}, ${n.account.tier ?? 'unranked'}) — ${reasonText(n, byValue, clanName)}`);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setToast({ message: `${name} list copied`, type: 'success' });
    } catch {
      setToast({ message: 'Could not copy — your browser blocked the clipboard', type: 'error' });
    }
  };

  return (
    <div className="card" style={{ padding: 'var(--space-md)' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-sm)', marginBottom: 'var(--space-sm)' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>
            {name} <span className="text-muted" style={{ fontWeight: 400, fontSize: '0.8rem' }}>· {picks.length} of {poolSize} in its pool · war size {warSize}</span>
          </h3>
          {byValue && expected != null && (
            <div className="text-muted" style={{ fontSize: '0.75rem', marginTop: 2 }}>
              Lineup: {expected.toFixed(1)}★ expected per war{steady != null && ` · ${steady} of ${Math.min(warSize, picks.length)} picks are the same however far the opponents have upgraded`}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', flexWrap: 'wrap' }}>
          <label className="text-muted" style={{ fontSize: '0.75rem' }}>
            Pick by{' '}
            <select className="input" value={from} onChange={(e) => setOpponentsFrom(clanId, e.target.value)} style={{ width: 'auto', padding: '4px 8px', display: 'inline-block' }}>
              {Object.entries(mixes).map(([id, m]) => (
                <option key={id} value={id}>stars vs {clanName.get(id) ?? 'a clan'}&apos;s {m.season} opponents</option>
              ))}
              <option value="">family rank</option>
            </select>
          </label>
          <label className="text-muted" style={{ fontSize: '0.75rem' }}>
            Takes{' '}
            <input type="number" min={0} className="input" value={size} onChange={(e) => setSize(clanId, Number(e.target.value))} style={{ width: 70, padding: '4px 8px', display: 'inline-block' }} />
          </label>
          <button className="btn btn-outline" onClick={copy} style={{ padding: '5px 10px', fontSize: '0.78rem' }}>
            <Copy size={13} /> Copy list
          </button>
        </div>
      </div>
      {picks.length === 0 && notPicked.length === 0 ? (
        <p className="text-muted" style={{ fontSize: '0.82rem', margin: 0 }}>Nobody in this clan&apos;s pool.</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={th}>#</th>
                <th style={th}>Account</th>
                <th style={th}>TH</th>
                <th style={th}>League</th>
                <th style={th}>Strength</th>
                <th style={{ ...th, textAlign: 'right' }}>Mirror 3★</th>
                {byValue && <th style={{ ...th, textAlign: 'right' }}>Exp. ★</th>}
                <th style={th} />
              </tr>
            </thead>
            <tbody>
              {picks.map((p) => (
                <tr key={p.account.playerTag} style={{ borderTop: p.position === warSize + 1 ? '2px dashed rgba(255,255,255,0.15)' : '1px solid rgba(255,255,255,0.05)', opacity: p.bench ? 0.75 : 1 }}>
                  <td style={{ ...td, color: 'var(--color-muted)' }}>{p.position}{p.bench && <span style={{ fontSize: '0.6rem' }}> bench</span>}</td>
                  <td style={{ ...td, whiteSpace: 'normal', minWidth: 180 }}>
                    <AccountCell account={p.account} forced={p.forced} miniOnly={notMain.has(p.account.playerTag)} movedFrom={p.movedDown ? clanName.get(p.account.homeClanId ?? '') ?? 'outside the season' : null} />
                  </td>
                  <td style={td}>{p.account.thLevel}</td>
                  <td style={{ ...td, fontSize: '0.76rem' }}>{tierLabel(p.account.leagueTier)}</td>
                  <td style={{ ...td, fontWeight: 600, color: p.account.tier ? TIER_COLOR[p.account.tier] : 'var(--color-muted)' }}>{p.account.tier ?? 'unranked'}</td>
                  <td style={{ ...td, textAlign: 'right' }}>{p.account.mirrorChance != null ? pct(p.account.mirrorChance) : '—'}</td>
                  {byValue && <td style={{ ...td, textAlign: 'right' }}>{p.expected != null ? p.expected.toFixed(2) : '—'}</td>}
                  <td style={{ ...td, textAlign: 'right' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <MoveSelect playerTag={p.account.playerTag} current={clanId} />
                      {p.forced ? <ForceButton playerTag={p.account.playerTag} clanId={null} /> : <CrossButton playerTag={p.account.playerTag} crossed={false} scope={scope} />}
                    </span>
                  </td>
                </tr>
              ))}
              {notPicked.length > 0 && (
                <tr style={{ borderTop: '2px solid rgba(255,255,255,0.15)' }}>
                  <td colSpan={byValue ? 8 : 7} style={{ ...td, paddingTop: 10 }}>
                    <button onClick={() => setShowNotPicked((v) => !v)} className="text-muted" style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {showNotPicked ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Not picked ({notPicked.length})
                    </button>
                  </td>
                </tr>
              )}
              {showNotPicked && notPicked.map((n) => (
                <tr key={n.account.playerTag} style={{ borderTop: '1px solid rgba(255,255,255,0.05)', opacity: 0.6 }}>
                  <td style={{ ...td, color: 'var(--color-muted)' }}>–</td>
                  <td style={{ ...td, whiteSpace: 'normal', minWidth: 180 }}>
                    <AccountCell account={n.account} miniOnly={n.reason !== 'crossed_main' && notMain.has(n.account.playerTag)} movedFrom={n.movedDown ? clanName.get(n.account.homeClanId ?? '') ?? 'outside the season' : null} />
                    <div style={{ fontSize: '0.7rem', color: n.reason === 'not_taken' || n.reason === 'unranked' ? 'var(--color-muted)' : 'var(--color-warning)' }}>{reasonText(n, byValue, clanName)}</div>
                  </td>
                  <td style={td}>{n.account.thLevel}</td>
                  <td style={{ ...td, fontSize: '0.76rem' }}>{tierLabel(n.account.leagueTier)}</td>
                  <td style={{ ...td, fontWeight: 600, color: n.account.tier ? TIER_COLOR[n.account.tier] : 'var(--color-muted)' }}>{n.account.tier ?? 'unranked'}</td>
                  <td style={{ ...td, textAlign: 'right' }}>{n.account.mirrorChance != null ? pct(n.account.mirrorChance) : '—'}</td>
                  {byValue && <td style={{ ...td, textAlign: 'right' }}>{n.reason === 'not_taken' && n.value != null ? n.value.toFixed(2) : '—'}</td>}
                  <td style={{ ...td, textAlign: 'right' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {n.reason !== 'crossed_out' && <MoveSelect playerTag={n.account.playerTag} current={n.endsUp?.clanId ?? null} />}
                      {n.reason === 'not_taken' || n.reason === 'unranked' ? (
                        <>
                          <ForceButton playerTag={n.account.playerTag} clanId={clanId} clanLabel={name} />
                          <CrossButton playerTag={n.account.playerTag} crossed={false} scope={scope} />
                        </>
                      ) : n.reason === 'crossed_main' ? <CrossButton playerTag={n.account.playerTag} crossed scope="main" />
                        : n.reason === 'crossed_out' ? <CrossButton playerTag={n.account.playerTag} crossed scope="season" />
                        : n.reason === 'forced_elsewhere' ? <ForceButton playerTag={n.account.playerTag} clanId={null} />
                        : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Why a not-picked account is not in this clan, and where it ends up. */
function reasonText(n: NotPicked<DraftAccountView>, byValue: boolean, clanName: Map<string, string>): string {
  const endsUp = n.endsUp ? `→ ${clanName.get(n.endsUp.clanId) ?? 'another clan'}${n.endsUp.bench ? ' (bench)' : ''}` : '→ not placed';
  switch (n.reason) {
    case 'not_taken': {
      const fellShort = n.value == null || n.cutoff == null ? '' : byValue
        ? `: ${n.value.toFixed(2)}★ a slot, the last place went to ${n.cutoff.toFixed(2)}★`
        : `: rank #${n.value}, the last place went to #${n.cutoff}`;
      return `Not taken${fellShort} ${endsUp}`;
    }
    case 'unranked': return `Unranked, so not planned ${endsUp}`;
    case 'crossed_main': return `Crossed out of the main clans ${endsUp}`;
    case 'crossed_out': return 'Crossed out of CWL this season';
    case 'opted_out': return 'Opted out of war in game';
    case 'forced_elsewhere': return `Forced into ${n.endsUp ? clanName.get(n.endsUp.clanId) ?? 'another clan' : 'another clan'}`;
  }
}

function SideList({ title, accounts, clanName, notMain, undo, movable }: {
  title: string; accounts: DraftAccountView[]; clanName: Map<string, string>; notMain: ReadonlySet<string>; undo?: CrossScope; movable?: boolean;
}) {
  return (
    <div className="card" style={{ padding: 'var(--space-md)' }}>
      <h3 style={{ margin: '0 0 var(--space-sm)', fontSize: '0.95rem' }}>
        {title} <span className="text-muted" style={{ fontWeight: 400 }}>({accounts.length})</span>
      </h3>
      {accounts.length === 0 ? (
        <p className="text-muted" style={{ fontSize: '0.82rem', margin: 0 }}>Nobody.</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '6px 16px' }}>
          {accounts.map((a) => (
            <div key={a.playerTag} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: '0.82rem' }}>
              <div style={{ minWidth: 0 }}>
                <AccountCell account={a} miniOnly={undo !== 'main' && notMain.has(a.playerTag)} movedFrom={null} />
                <div className="text-muted" style={{ fontSize: '0.68rem' }}>
                  TH{a.thLevel} · {a.tier ?? 'unranked'} · {clanName.get(a.homeClanId ?? '') ?? a.homeClanName ?? 'no clan'}
                </div>
              </div>
              {undo ? <CrossButton playerTag={a.playerTag} crossed scope={undo} /> : movable ? <MoveSelect playerTag={a.playerTag} current={null} /> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AccountCell({ account: a, movedFrom, miniOnly, forced }: { account: DraftAccountView; movedFrom: string | null; miniOnly?: boolean; forced?: boolean }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '3px 6px' }}>
      <span style={{ overflowWrap: 'anywhere' }}>{a.name}</span>
      {a.personName && a.personName !== a.name && <span className="text-muted" style={{ fontSize: '0.7rem' }}>{a.personName}</span>}
      {forced && <Chip color="var(--color-cta)">FORCED IN</Chip>}
      {a.optedOut && <Chip color="var(--color-warning)">OPTED OUT</Chip>}
      {miniOnly && <Chip color="var(--color-muted)">MINI ONLY</Chip>}
      {a.elder && <Chip color="var(--color-warning)">ELDER</Chip>}
      {a.activeStrikes > 0 && <Chip color="var(--color-danger)">{a.activeStrikes > 1 ? `${a.activeStrikes} STRIKES` : 'STRIKE'}</Chip>}
      {!a.personId && <Chip color="var(--color-warning)">UNLINKED</Chip>}
      {a.ruleBreaker && <Chip color="var(--color-warning)">RULE BREAKER</Chip>}
      {a.banned && <Chip color="var(--color-danger)">BANNED</Chip>}
      {!a.inFamily && <Chip color="var(--color-muted)">AWAY</Chip>}
      {movedFrom && <span className="text-muted" style={{ fontSize: '0.68rem' }}>from {movedFrom}</span>}
    </div>
  );
}

function CrossButton({ playerTag, crossed, scope }: { playerTag: string; crossed: boolean; scope: CrossScope }) {
  const setCrossed = useCwlDraftStore((s) => s.setCrossed);
  const saving = useCwlDraftStore((s) => s.savingTag === playerTag);
  const label = crossed
    ? scope === 'main' ? 'Bring back into the main clans' : 'Bring back into CWL'
    : scope === 'main' ? 'Cross out of the main clans — can still play in a mini clan' : 'Cross out — out of CWL this season';
  return (
    <button
      onClick={() => setCrossed(playerTag, !crossed, scope)}
      disabled={saving}
      aria-label={label}
      title={label}
      style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: crossed ? 'var(--color-cta)' : 'var(--color-danger)', display: 'inline-flex', padding: 2, opacity: saving ? 0.4 : 1 }}
    >
      {crossed ? <RotateCcw size={15} /> : <X size={15} />}
    </button>
  );
}

/**
 * Move any player to any clan of the season: forces them into that clan's lineup (draft.ts), up or down,
 * whatever the ranking says. Offers a release when the player is forced already.
 */
function MoveSelect({ playerTag, current }: { playerTag: string; current: string | null }) {
  const clans = useCwlDraftStore((s) => s.data?.clans);
  const forcedTo = useCwlDraftStore((s) => s.forced.get(playerTag));
  const setForced = useCwlDraftStore((s) => s.setForced);
  const saving = useCwlDraftStore((s) => s.savingTag === playerTag);
  if (!clans) return null;
  return (
    <select
      className="input"
      value=""
      disabled={saving}
      aria-label="Move to another clan"
      onChange={(e) => {
        const v = e.target.value;
        if (v === 'release') setForced(playerTag, null);
        else if (v) setForced(playerTag, v);
      }}
      style={{ width: 'auto', padding: '2px 4px', fontSize: '0.72rem' }}
    >
      <option value="">Move…</option>
      {clans.filter((c) => c.clanId !== current).map((c) => (
        <option key={c.clanId} value={c.clanId}>to {c.name}</option>
      ))}
      {forcedTo && <option value="release">release: ranking decides</option>}
    </select>
  );
}

function ForceButton({ playerTag, clanId, clanLabel }: { playerTag: string; clanId: string | null; clanLabel?: string }) {
  const setForced = useCwlDraftStore((s) => s.setForced);
  const saving = useCwlDraftStore((s) => s.savingTag === playerTag);
  const label = clanId ? `Force into ${clanLabel ?? 'this clan'}'s lineup` : 'Release the force — the ranking decides again';
  return (
    <button
      onClick={() => setForced(playerTag, clanId)}
      disabled={saving}
      aria-label={label}
      title={label}
      style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--color-cta)', display: 'inline-flex', padding: 2, opacity: saving ? 0.4 : 1 }}
    >
      {clanId ? <Pin size={15} /> : <PinOff size={15} />}
    </button>
  );
}

function Chip({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <span style={{ fontSize: '0.56rem', fontWeight: 700, letterSpacing: '0.04em', color, border: `1px solid ${color}`, borderRadius: 999, padding: '0 5px', whiteSpace: 'nowrap' }}>
      {children}
    </span>
  );
}
