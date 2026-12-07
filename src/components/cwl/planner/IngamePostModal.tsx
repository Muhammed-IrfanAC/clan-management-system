'use client';

import { useEffect, useState } from 'react';
import { X, Activity, Send, MessageSquare, Copy, Check } from 'lucide-react';
import { useCwlPlannerStore } from '@/lib/stores/cwlPlannerStore';
import { DEFAULT_INGAME_LIMIT, MAX_INGAME_LIMIT, MIN_INGAME_LIMIT, clampLimit } from '@/lib/cwl/ingamePost';

const LIMIT_KEY = 'clanops.cwl.ingameLimit';

function storedLimit(): number {
  if (typeof window === 'undefined') return DEFAULT_INGAME_LIMIT;
  return clampLimit(Number(window.localStorage.getItem(LIMIT_KEY) ?? DEFAULT_INGAME_LIMIT));
}

/**
 * The attack groups as in-game chat messages (cwl/ingamePost.ts), split to the game's message limit.
 * Each can be copied straight from here, or the whole set posted to the leadership channel, one
 * Discord message per chat message, for copying on a phone. The preview is what gets posted.
 */
export default function IngamePostModal({ onClose }: { onClose: () => void }) {
  const preview = useCwlPlannerStore((s) => s.ingamePreview);
  const loading = useCwlPlannerStore((s) => s.loadingIngamePreview);
  const posting = useCwlPlannerStore((s) => s.postingIngame);
  const loadPreview = useCwlPlannerStore((s) => s.loadIngamePreview);
  const clearPreview = useCwlPlannerStore((s) => s.clearIngamePreview);
  const postIngame = useCwlPlannerStore((s) => s.postIngame);
  const [limit, setLimit] = useState(storedLimit);
  const [draft, setDraft] = useState(String(limit));
  const [copied, setCopied] = useState<number | null>(null);

  useEffect(() => {
    loadPreview(limit);
  }, [loadPreview, limit]);
  useEffect(() => () => clearPreview(), [clearPreview]);

  const commitLimit = () => {
    const next = clampLimit(Number(draft));
    setDraft(String(next));
    if (next === limit) return;
    window.localStorage.setItem(LIMIT_KEY, String(next));
    setLimit(next);
  };

  const copy = async (i: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(i);
      setTimeout(() => setCopied((c) => (c === i ? null : c)), 1500);
    } catch {
      /* clipboard refused (insecure context); the text is selectable anyway */
    }
  };

  const messages = preview?.messages ?? [];

  return (
    <div className="modal-overlay">
      <div className="modal-content" style={{ maxWidth: '680px', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: 'var(--space-lg)', borderBottom: '1px solid var(--color-border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
            <MessageSquare size={18} className="text-cta" />
            <h2 style={{ fontSize: '1.1rem', margin: 0 }}>In-game messages{preview?.roundNumber ? ` for war ${preview.roundNumber}` : ''}</h2>
          </div>
          <button className="btn btn-outline" style={{ border: 'none', padding: 6 }} aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-lg)' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.82rem', marginBottom: 'var(--space-sm)' }}>
            Max characters per message
            <input
              type="number"
              className="input"
              min={MIN_INGAME_LIMIT}
              max={MAX_INGAME_LIMIT}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitLimit}
              onKeyDown={(e) => e.key === 'Enter' && commitLimit()}
              style={{ width: 80, padding: '4px 6px' }}
            />
          </label>
          <p className="text-muted" style={{ fontSize: '0.78rem', margin: '0 0 var(--space-md)' }}>
            Groups are kept whole where they fit; a group too long for one message is split between names. Posting sends these to the
            leadership channel, one Discord message each, so each can be copied on a phone and pasted into the clan chat in order.
          </p>

          {loading || !preview ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-2xl)' }}>
              <Activity className="animate-spin text-muted" size={22} />
            </div>
          ) : !messages.length ? (
            <p className="text-muted" style={{ fontSize: '0.85rem' }}>{preview.reason ?? 'Nothing to post.'}</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
              {messages.map((text, i) => (
                <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', border: '1px solid var(--color-border)', borderRadius: 8, padding: '6px 8px' }}>
                  <span className="text-muted" style={{ fontSize: '0.72rem', fontVariantNumeric: 'tabular-nums', minWidth: 18, paddingTop: 2 }}>{i + 1}</span>
                  <div style={{ flex: 1, fontSize: '0.82rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{text}</div>
                  <span className="text-muted" style={{ fontSize: '0.7rem', fontVariantNumeric: 'tabular-nums', paddingTop: 2 }}>
                    {text.length}/{preview.limit}
                  </span>
                  <button className="btn btn-outline" style={{ border: 'none', padding: 4 }} aria-label={`Copy message ${i + 1}`} onClick={() => copy(i, text)}>
                    {copied === i ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)', padding: 'var(--space-lg)', borderTop: '1px solid var(--color-border)' }}>
          <button className="btn btn-outline" style={{ border: 'none' }} onClick={onClose}>Close</button>
          <button
            className="btn btn-primary"
            disabled={loading || posting || !messages.length}
            onClick={async () => {
              if (await postIngame(limit)) onClose();
            }}
          >
            <Send size={15} />
            {posting ? 'Posting…' : `Post ${messages.length || ''} to leadership channel`}
          </button>
        </div>
      </div>
    </div>
  );
}
