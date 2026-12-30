'use client';
import { useEffect, useState } from 'react';
import { post } from '@/lib/api';
import { Tip, useMe } from '../kit';

export interface PresenceUser {
  userId: string;
  name: string;
  role: string;
  tab: string;
  at: string;
}

const TAB_LABEL: Record<string, string> = {
  build: 'Build',
  edit: 'Build',
  audiences: 'Audiences',
  checks: 'Checks',
  review: 'Review',
  release: 'Release',
  history: 'History',
  translations: 'Translations',
  faces: 'People',
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts.at(-1)![0] ?? ''}`.toUpperCase();
}

/**
 * Compact live viewer avatars for the workspace header.
 * Uses visibility-aware heartbeats (and SSE push over HTTPS/HTTP2 while the tab is visible)
 * so HTTP/1.1 multi-tab sessions never exhaust the browser's 6-connection-per-origin pool.
 * Leaves cleanly via keepalive DELETE on unmount, and only renders *other* active viewers.
 */
export function PresenceAvatars({ emailId, tab }: { emailId: string; tab: string }) {
  const me = useMe();
  const [active, setActive] = useState<PresenceUser[]>([]);

  // Heartbeat immediately on mount/tab change and periodically while the tab is visible.
  useEffect(() => {
    let alive = true;
    const beat = () => {
      if (document.visibilityState === 'hidden') return;
      void post<{ active: PresenceUser[] }>(`/v1/emails/${emailId}/presence`, { tab })
        .then((r) => {
          if (alive && Array.isArray(r?.active)) setActive(r.active);
        })
        .catch(() => undefined);
    };
    beat();
    const iv = setInterval(beat, 5_000);
    const onVis = () => { if (document.visibilityState === 'visible') beat(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [emailId, tab]);

  // Subscribe to SSE presence updates over HTTPS (HTTP/2 multiplexed) when visible,
  // and notify the server on unmount / pagehide with keepalive.
  useEffect(() => {
    let alive = true;
    let es: EventSource | null = null;
    let errs = 0;

    const leave = () => {
      void fetch(`/api/v1/emails/${emailId}/presence`, { method: 'DELETE', keepalive: true }).catch(() => undefined);
    };

    const closeStream = () => {
      es?.close();
      es = null;
    };

    const openStream = () => {
      if (!alive || es || typeof EventSource === 'undefined') return;
      if (location.protocol !== 'https:' || document.visibilityState !== 'visible') return;
      try {
        es = new EventSource(`/api/v1/emails/${emailId}/presence`);
        es.addEventListener('presence', (ev) => {
          errs = 0;
          try {
            const payload = JSON.parse((ev as MessageEvent).data) as { active?: PresenceUser[] };
            if (alive && Array.isArray(payload?.active)) setActive(payload.active);
          } catch {
            // Ignore malformed SSE payload.
          }
        });
        es.onerror = () => {
          errs += 1;
          if (es && (es.readyState === EventSource.CLOSED || errs >= 3)) closeStream();
        };
      } catch {
        // Silent fallback to heartbeat polling.
      }
    };

    const connectTimer = setTimeout(openStream, 1500);
    const onVis = () => { if (document.visibilityState === 'visible') openStream(); else closeStream(); };

    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', leave);
    return () => {
      alive = false;
      clearTimeout(connectTimer);
      closeStream();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [emailId]);

  const others = active.filter((u) => u.userId !== me.id);
  if (!others.length) return null;

  const shown = others.slice(0, 4);
  const extra = others.length - shown.length;

  return (
    <div role="group" aria-label="Also viewing" className="mr-1.5 flex shrink-0 items-center gap-1 max-md:hidden">
      {shown.map((u) => {
        const where = TAB_LABEL[u.tab] ?? u.tab;
        const init = initials(u.name);
        const tipText = `${u.name} · ${where}`;
        return (
          <Tip key={u.userId} label={tipText}>
            <button
              type="button"
              aria-label={`${init} — ${tipText}`}
              className="grid size-7 shrink-0 cursor-default place-items-center rounded-full bg-act-wash text-[11px] font-bold text-act-dark ring-1 ring-sheet outline-act"
            >
              <span aria-hidden>{init}</span>
            </button>
          </Tip>
        );
      })}
      {extra > 0 && (
        <Tip label={others.slice(4).map((u) => `${u.name} · ${TAB_LABEL[u.tab] ?? u.tab}`).join(', ')}>
          <button
            type="button"
            aria-label={`+${extra} more viewing`}
            className="grid size-7 shrink-0 cursor-default place-items-center rounded-full bg-desk text-[11px] font-semibold text-ink-2 ring-1 ring-sheet outline-act"
          >
            <span aria-hidden>+{extra}</span>
          </button>
        </Tip>
      )}
    </div>
  );
}
