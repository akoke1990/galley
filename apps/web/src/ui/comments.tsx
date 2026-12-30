'use client';
import { Fragment, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { post, useData } from '@/lib/api';
import { elementsOf, nounOf, when, words } from '@/lib/doc';
import type { Comment } from '@/lib/types';
import type { Sel } from './builder/canvas';
import { Button, Loading, useAction, useCan } from './kit';
import { useSpace } from './workspace';

interface MentionableUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Renders comment copy with `@mentions` subtly emphasized. */
function CommentBody({ text, users }: { text: string; users: MentionableUser[] }) {
  const parts = useMemo(() => {
    if (!text.includes('@')) return [text];
    const fullNames = [...users]
      .filter((u) => u.name.trim().includes(' '))
      .sort((a, b) => b.name.length - a.name.length)
      .map((u) => `@${escapeRe(u.name.trim())}`);
    const alt = [
      '@"[^"\\n]{1,100}"',
      '@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}',
      ...fullNames,
      "@[A-Za-z0-9._'-]{2,80}",
    ].join('|');
    const re = new RegExp(`(^|[\\s([{"',;:!?])(${alt})(?=$|[\\s.,;:!?)\\]"'])`, 'gi');
    const out: ReactNode[] = [];
    let last = 0;
    let key = 0;
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      const lead = m[1] ?? '';
      const token = m[2] ?? '';
      const start = idx + lead.length;
      if (start > last) out.push(text.slice(last, start));
      out.push(
        <span key={key++} className="font-semibold text-act-dark">
          {token}
        </span>,
      );
      last = start + token.length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }, [text, users]);

  return (
    <p className="whitespace-pre-wrap break-words">
      {parts.map((p, i) => (
        <Fragment key={i}>{p}</Fragment>
      ))}
    </p>
  );
}

/** Textarea with keyboard- and mouse-accessible `@mention` autocomplete. */
function MentionField({
  id,
  value,
  onChange,
  users,
  rows = 2,
  autoFocus,
  className = 'field',
  ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  users: MentionableUser[];
  rows?: number;
  autoFocus?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(value.length);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const before = value.slice(0, caret);
  const hit = /(?:^|[\s([{"',;:!?])@([^\n@]{0,24})$/.exec(before);
  const rawQuery = hit?.[1];
  const validTrigger = rawQuery !== undefined && !/^\s/.test(rawQuery) && !/\s{2}/.test(rawQuery);
  const atIndex = validTrigger && hit ? before.length - rawQuery.length - 1 : -1;
  const query = validTrigger ? rawQuery.toLowerCase() : '';

  const matches = useMemo(() => {
    if (!validTrigger || !users.length) return [];
    return users
      .filter((u) => !query || u.name.toLowerCase().includes(query) || u.email.toLowerCase().includes(query))
      .slice(0, 6);
  }, [validTrigger, users, query]);

  const open = validTrigger && atIndex >= 0 && dismissedAt !== atIndex && matches.length > 0;
  const safeActive = matches.length ? Math.min(active, matches.length - 1) : 0;

  const pick = (u: MentionableUser) => {
    if (atIndex < 0) return;
    const token = /\s/.test(u.name) ? `@"${u.name}" ` : `@${u.name} `;
    const next = value.slice(0, atIndex) + token + value.slice(caret);
    const nextCaret = atIndex + token.length;
    onChange(next);
    setCaret(nextCaret);
    setActive(0);
    setDismissedAt(null);
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  };

  return (
    <div className="relative">
      <textarea
        ref={ref}
        id={id}
        aria-label={ariaLabel}
        className={className}
        rows={rows}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setActive(0);
          setDismissedAt(null);
        }}
        onClick={(e) => setCaret(e.currentTarget.selectionStart ?? value.length)}
        onKeyUp={(e) => {
          if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
            setCaret(e.currentTarget.selectionStart ?? value.length);
          }
        }}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((i) => (i + 1) % matches.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((i) => (i - 1 + matches.length) % matches.length);
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            const chosen = matches[safeActive];
            if (chosen) pick(chosen);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setDismissedAt(atIndex);
          }
        }}
      />
      {open && (
        <div
          role="region"
          aria-label="Mention a teammate"
          data-layer
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border border-line bg-sheet p-1 shadow-lift motion-safe:animate-pop"
        >
          <ul className="space-y-0.5">
            {matches.map((u, i) => (
              <li key={u.id}>
                <button
                  type="button"
                  aria-current={i === safeActive ? 'true' : undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(u);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                    i === safeActive ? 'bg-act-wash text-act-dark' : 'hover:bg-well'
                  }`}
                >
                  <span className="min-w-0 truncate font-semibold">{u.name}</span>
                  <span className="shrink-0 text-xs text-soft">{words(u.role)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function Comments({
  list,
  reload,
  at,
  onPick,
  variant,
}: {
  list?: Comment[];
  reload: () => Promise<unknown>;
  at: Sel | null;
  onPick: (s: Sel) => void;
  variant?: string;
}) {
  const { email, doc } = useSpace();
  const can = useCan();
  const { busy, run } = useAction();
  const [body, setBody] = useState('');
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const [old, setOld] = useState(false);
  const noteId = useId();
  const canWrite = can('comment.write');
  const mentionable = useData<MentionableUser[]>(canWrite ? '/v1/users/mentionable' : null).data ?? [];

  const place = (m?: number | null, e?: number | null) => {
    const mod = doc.modules.find((x) => x.id === m);
    const el = mod && elementsOf(mod).find((x) => x.id === e);
    return mod ? `${mod.name}${el ? `, ${(el.name ?? el.type).toLowerCase()}` : ''}` : m ? 'a removed section' : `the whole ${nounOf(email)}`;
  };

  if (!list) return <Loading />;
  const roots = list.filter((c) => !c.parentId);
  const open = roots.filter((c) => !c.resolvedAt);
  const closed = roots.filter((c) => c.resolvedAt);

  const send = (b: string, extra: object) =>
    run('send', async () => {
      await post(`/v1/emails/${email.id}/comments`, { body: b, ...extra });
      await reload();
    });

  const thread = (c: Comment, n?: number) => (
    <li key={c.id} className="space-y-2 rounded-xl bg-well p-3.5">
      <div className="flex items-start gap-2">
        {n && c.moduleId !== null && (
          <button
            type="button"
            aria-label={`Show note ${n} on the page`}
            onClick={() => onPick({ moduleId: c.moduleId!, ...(c.elementId ? { elementId: c.elementId } : {}) })}
            className="grid size-7 shrink-0 place-items-center rounded-full rounded-bl-[4px] bg-act font-mono text-xs font-semibold text-white"
          >
            {n}
          </button>
        )}
        <div className="min-w-0">
          <p className="text-xs text-soft">
            <strong className="text-ink">{c.author}</strong> on {place(c.moduleId, c.elementId)} · v{c.saveVersion} · {when(c.createdAt)}
          </p>
          <CommentBody text={c.body} users={mentionable} />
        </div>
      </div>
      {list
        .filter((r) => r.parentId === c.id)
        .map((r) => (
          <div key={r.id} className="border-l-2 border-line pl-3">
            <p className="text-xs text-soft">
              <strong className="text-ink">{r.author}</strong> · {when(r.createdAt)}
            </p>
            <CommentBody text={r.body} users={mentionable} />
          </div>
        ))}
      {canWrite &&
        (reply?.id === c.id ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send(reply.text, { parentId: c.id }).then(() => setReply(null));
            }}
          >
            <MentionField
              ariaLabel="Reply"
              rows={2}
              autoFocus
              value={reply.text}
              onChange={(text) => setReply({ id: c.id, text })}
              users={mentionable}
            />
            <div className="flex gap-2">
              <Button small type="submit" disabled={!reply.text.trim()} busy={!!busy}>
                Reply
              </Button>
              <Button small onClick={() => setReply(null)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex gap-1">
            {!c.resolvedAt && (
              <Button small look="quiet" onClick={() => setReply({ id: c.id, text: '' })}>
                Reply
              </Button>
            )}
            <Button
              small
              look="quiet"
              onClick={() =>
                void run('r', async () => {
                  await post(`/v1/emails/${email.id}/comments/${c.id}/resolve`, { resolved: !c.resolvedAt });
                  await reload();
                })
              }
            >
              {c.resolvedAt ? 'Reopen' : 'Resolve'}
            </Button>
          </div>
        ))}
    </li>
  );

  let n = 0;
  return (
    <div className="space-y-3">
      {canWrite && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void send(body, { ...(at ?? {}), ...(variant && at ? { variant } : {}) }).then(() => setBody(''));
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor={noteId} className="block text-sm">
              <span className="font-semibold">Add a note</span> on{' '}
              <span className={at ? 'font-semibold text-act' : ''}>{place(at?.moduleId, at?.elementId)}</span>
            </label>
            <MentionField
              id={noteId}
              className="field block"
              rows={2}
              value={body}
              onChange={setBody}
              users={mentionable}
            />
          </div>
          {!at && (
            <p className="text-xs text-soft">
              Select something on the page to pin the note to it.{mentionable.length > 0 && ' Type @ to mention a teammate.'}
            </p>
          )}
          <Button small type="submit" disabled={!body.trim()} busy={!!busy}>
            Add note
          </Button>
        </form>
      )}
      {open.length ? (
        <ul className="space-y-2">{open.map((c) => thread(c, c.moduleId !== null ? ++n : undefined))}</ul>
      ) : (
        <p className="text-sm text-soft">No open notes.</p>
      )}
      {closed.length > 0 && (
        <>
          <Button small look="quiet" onClick={() => setOld(!old)}>
            {old ? 'Hide' : 'Show'} {closed.length} resolved
          </Button>
          {old && <ul className="space-y-2 opacity-80">{closed.map((c) => thread(c))}</ul>}
        </>
      )}
    </div>
  );
}
