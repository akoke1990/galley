'use client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Doc } from '@galley/ast';
import type { Declined } from '@galley/governance';
import { api, post, useData } from '@/lib/api';
import { calm } from '@/lib/motion';
import { nameOf, placeOf } from '@/lib/ops';
import type { Connection, EmailFull, Library, LibraryBrief, Written } from '@/lib/types';
import { usePage } from '@/ui/builder/builder';
import { Canvas, type Mark } from '@/ui/builder/canvas';
import { Icon, type IconName } from '@/ui/icons';
import {
  Button,
  ChangeRow,
  Field,
  LinkButton,
  Loading,
  Note,
  Select,
  Text,
  Working,
  linkLook,
  useAction,
} from '@/ui/kit';
import { Miniature } from '@/ui/miniature';
import { Page } from '@/ui/shell';

const HANDOFF = 'galley.brief';
interface Draft extends Written {
  email: Omit<EmailFull, 'library'>;
}

type StartKind = 'brief' | 'template' | 'modules';

const KINDS: [StartKind, string, string, IconName][] = [
  ['brief', 'From a brief', 'The draft writer fills a template', 'file'],
  ['template', 'From a template', 'Start with approved sections', 'campaigns'],
  ['modules', 'From modules', 'Choose sections yourself', 'modules'],
];

const Part = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section className="sheet space-y-5 p-6 max-sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="title text-xl">{title}</h2>
      {action}
    </div>
    {children}
  </section>
);

export default function NewCampaign() {
  const router = useRouter();
  const { busy, run } = useAction();
  const libs = useData<LibraryBrief[]>('/v1/libraries');
  const [libId, setLib] = useState('');
  const { data: lib, stale } = useData<Library>(
    libId || libs.data?.[0]?.id ? `/v1/libraries/${libId || libs.data![0]!.id}` : null,
    true,
  );
  const [kind, setKind] = useState<StartKind>('brief');
  const [name, setName] = useState('');
  const [tplId, setTpl] = useState('');
  const [lang, setLang] = useState('');
  const [brief, setBrief] = useState('');
  const [keys, setKeys] = useState<string[]>([]);
  const [channel, setChannel] = useState<'email' | 'landing_page'>('email');
  const [task, setTask] = useState('');
  const [connId, setConn] = useState('');
  const [done, setDone] = useState<Draft>();
  const [over, setOver] = useState(false);

  // Home hands over what was typed there, and which way to start.
  useEffect(() => {
    const b = sessionStorage.getItem(HANDOFF);
    const k = new URLSearchParams(location.search).get('start');
    if (b) {
      setBrief(b);
      sessionStorage.removeItem(HANDOFF);
    }
    if (k === 'template' || k === 'modules') setKind(k);
  }, []);

  const work = useData<Connection[]>('/v1/connections').data?.filter((c) => c.kind === 'work') ?? [];
  const llm = useData<{ label: string; model: string; provider: string }>('/v1/settings/llm').data;
  const kits = lib?.templates.filter((t) => t.channel !== 'signature') ?? [];
  const tpl = kits.find((t) => t.id === tplId) ?? kits[0];
  const start = useData<{ doc: Doc }>(
    tpl && kind !== 'modules' ? `/v1/templates/${tpl.id}` : null,
  ).data;

  if (!libs.data || !lib) {
    return (
      <Page title="New campaign">
        <Loading error={libs.error} what="Opening your libraries" />
      </Page>
    );
  }
  if (done) return <Arrived d={done} library={lib?.name} />;

  const language = lib.config.languages.includes(lang) ? lang : lib.config.languages[0]!;
  const fixed = [lib.config.fixedHeader, lib.config.fixedFooter];
  const writer =
    llm &&
    (llm.provider === 'mock'
      ? 'Written by the built-in sample writer, which follows simple rules. An admin can connect your own model.'
      : `Written by ${llm.label} (${llm.model}).`);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run('go', async () => {
      if (kind === 'brief') {
        setDone(await post<Draft>('/v1/ai/drafts', { name, template_id: tpl!.id, brief, language }));
        scrollTo(0, 0);
        return;
      }
      const r = await post<{ email: EmailFull }>('/v1/emails', {
        name,
        language,
        ...(kind === 'template' ? { template_id: tpl!.id } : { library_id: lib.id, modules: keys, channel }),
      });
      router.push(`/emails/${r.email.id}`);
    });
  };

  const readFile = (f: File) =>
    run('file', async () => {
      const b = new FormData();
      b.append('file', f);
      const r = await api<{ text: string; name: string }>('POST', '/v1/briefs/read', b);
      setBrief(r.text);
      if (!name) setName(r.name.replace(/\.\w+$/, ''));
    });

  const pull = () =>
    run('task', async () => {
      const r = await post<{ title: string; text: string }>('/v1/briefs', {
        connection_id: connId || work[0]!.id,
        task_id: task.trim(),
      });
      setBrief(r.text);
      if (!name) setName(r.title);
    });

  const choices = lib.modules.filter((m) => !fixed.includes(m.key) && m.channels.includes(channel));
  const picked = keys.flatMap((k) => lib.modules.filter((m) => m.key === k));
  const frame = channel === 'email' ? fixed.map((k) => lib.modules.find((m) => m.key === k)) : [];
  const preview = kind === 'modules' ? [frame[0], ...picked, frame[1]].filter((m) => !!m) : start?.doc.modules;

  const canSubmit =
    !stale &&
    !!name.trim() &&
    (kind === 'modules' ? keys.length > 0 : !!tpl);

  return (
    <Page title="New campaign">
      <form
        onSubmit={submit}
        className="grid gap-x-7 gap-y-6 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]"
      >
        <div className="min-w-0 space-y-6">
          <fieldset>
            <legend className="mb-2 font-semibold">How do you want to start?</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {KINDS.map(([k, l, d, i]) => (
                <label
                  key={k}
                  className={`relative flex min-w-0 cursor-pointer gap-2.5 rounded-sheet bg-sheet px-3.5 py-3.5 transition-shadow duration-150 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-act ${
                    kind === k ? 'shadow-[inset_0_0_0_2px_var(--color-act)]' : 'shadow-sheet hover:shadow-lift'
                  }`}
                >
                  <input
                    type="radio"
                    name="kind"
                    className="absolute inset-0 z-1 size-full cursor-pointer appearance-none outline-none"
                    checked={kind === k}
                    onChange={() => setKind(k)}
                  />
                  <Icon n={i} size={20} className={kind === k ? 'text-act' : 'text-soft'} />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold leading-snug">{l}</span>
                    <span className="mt-0.5 block text-xs text-soft leading-snug">{d}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {kind === 'brief' && (
            <Part title="The brief">
              <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
                {work.length > 0 && (
                  <div className="flex flex-wrap items-end gap-2">
                    {work.length > 1 && (
                      <Select
                        label="Pull from"
                        value={connId || work[0]!.id}
                        onChange={setConn}
                        options={work.map((c) => ({ value: c.id, label: c.name }))}
                      />
                    )}
                    <div className="w-32">
                      <Text
                        label="Task ID"
                        value={task}
                        onChange={(e) => setTask(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (task.trim()) void pull();
                          }
                        }}
                      />
                    </div>
                    <Button onClick={pull} busy={busy === 'task'} disabled={!task.trim()}>
                      Get brief
                    </Button>
                  </div>
                )}
                <label
                  className={`${linkLook('quiet')} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-act`}
                >
                  <Icon n="file" />
                  {busy === 'file' ? 'Reading…' : 'Upload a file'}
                  <input
                    type="file"
                    aria-label="Upload a brief"
                    accept=".docx,.pdf,.md,.txt"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void readFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
              <div
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    setOver(true);
                  }
                }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => {
                  const f = e.dataTransfer.files[0];
                  setOver(false);
                  if (f) {
                    e.preventDefault();
                    void readFile(f);
                  }
                }}
                className={over ? 'outline-2 outline-offset-4 outline-act outline-dashed' : ''}
              >
                <Field label="Brief" hint="Paste it, or drop a Word, PDF, Markdown or text file here.">
                  {(a) => (
                    <textarea
                      {...a}
                      rows={14}
                      required
                      minLength={20}
                      value={brief}
                      onChange={(e) => setBrief(e.target.value)}
                      placeholder="Audience, message, offer, call to action and tone"
                      className="field !p-4 leading-relaxed"
                    />
                  )}
                </Field>
              </div>
            </Part>
          )}

          {kind === 'modules' && (
            <Part title="Sections">
              <div className="max-w-52">
                <Select
                  label="Type"
                  value={channel}
                  onChange={(v) => {
                    setChannel(v as typeof channel);
                    setKeys([]);
                  }}
                  options={[
                    { value: 'email', label: 'Email' },
                    { value: 'landing_page', label: 'Landing page' },
                  ]}
                />
              </div>
              <fieldset>
                <legend className="text-sm font-semibold">Sections, in the order you pick them</legend>
                <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-3">
                  {choices.map((m) => {
                    const at = keys.indexOf(m.key);
                    return (
                      <label
                        key={m.key}
                        className={`relative flex cursor-pointer flex-col overflow-hidden rounded-xl bg-sheet transition-shadow duration-150 has-focus-visible:outline-2 has-focus-visible:outline-act ${
                          at >= 0 ? 'ring-2 ring-act' : 'shadow-sheet hover:shadow-lift'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="absolute inset-0 z-1 size-full cursor-pointer appearance-none outline-none"
                          checked={at >= 0}
                          onChange={(e) =>
                            setKeys((k) => (e.target.checked ? [...k, m.key] : k.filter((x) => x !== m.key)))
                          }
                        />
                        <span className="relative flex h-28 items-start justify-center overflow-hidden bg-desk px-3 pt-3">
                          <Miniature
                            modules={[m]}
                            brand={lib.brand}
                            width={150}
                            className="rounded-t-[4px] shadow-sheet"
                          />
                          {at >= 0 && (
                            <span className="absolute top-1.5 right-1.5 grid size-6 place-items-center rounded-full bg-act text-xs font-bold text-white">
                              {at + 1}
                            </span>
                          )}
                        </span>
                        <span className="p-3">
                          <span className="block text-sm font-semibold">{m.name}</span>
                          <span className="block text-xs text-soft">{m.rationale}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </Part>
          )}

          <Part title="Where it belongs">
            <Text
              label="Campaign name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={255}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                label="Library"
                value={libId || lib.id}
                onChange={(v) => {
                  setLib(v);
                  setTpl('');
                  setKeys([]);
                }}
                options={libs.data.map((l) => ({ value: l.id, label: l.name }))}
                hint="Its brand rules, sections and approval steps apply."
              />
              <Select
                label="Language"
                value={language}
                onChange={setLang}
                options={lib.config.languages.map((l) => ({ value: l, label: l }))}
              />
            </div>
          </Part>
        </div>

        <aside aria-label="What you start with" className="min-w-0 self-start lg:sticky lg:top-6">
          <div className="sheet overflow-hidden">
            <div className="space-y-4 p-5">
              {kind !== 'modules' &&
                (tpl ? (
                  <Select
                    label="Template"
                    value={tpl.id}
                    onChange={setTpl}
                    hint={tpl.description}
                    options={kits.map((t) => ({
                      value: t.id,
                      label: `${t.name}${t.channel === 'landing_page' ? ' (landing page)' : ''}`,
                    }))}
                  />
                ) : (
                  <Note>This library has no templates yet. Start from modules.</Note>
                ))}
              <Button type="submit" look="main" className="w-full" busy={busy === 'go'} disabled={!canSubmit}>
                {kind === 'brief' ? 'Write draft' : 'Create draft'}
              </Button>
              {kind === 'brief' && (
                <p className="text-xs text-soft">{writer} Your brand rules check every line.</p>
              )}
            </div>
            <div className="relative max-h-[27rem] overflow-hidden bg-desk px-8 pt-7">
              {busy === 'go' && kind === 'brief' && (
                <div className="absolute inset-x-4 top-4 z-1">
                  <Working what="Writing the draft">
                    Each line is checked against your brand rules as it arrives.
                  </Working>
                </div>
              )}
              {preview?.length ? (
                <Miniature modules={preview} brand={lib.brand} width={270} className="paper mx-auto max-w-full" />
              ) : (
                <p className="py-10 text-center text-sm text-soft">
                  {kind === 'modules' ? 'Pick sections to see the page take shape.' : tpl ? 'Opening the template…' : 'There is no template to show.'}
                </p>
              )}
            </div>
          </div>
        </aside>
      </form>
    </Page>
  );
}

/** The first proof: the page itself, with every place the rules stepped in marked on it. */
function Arrived({ d, library }: { d: Draft; library?: string }) {
  const { email, rounds } = d;
  const page = usePage(email.id, email.content_hash);
  const same = (x: Declined) => `${x.path}|${String(x.attempted)}|${x.message}`;
  // A place that failed in every pass is one row, not three.
  const caught = [
    ...new Map([...rounds.flatMap((r) => r.declined), ...d.declined, ...d.flagged].map((x) => [same(x), x])).values(),
  ];
  const wrote = d.applied.length;
  const kept = new Set(d.declined.map(same));
  const check = new Set(d.flagged.map(same));
  const where = (c: Declined) => nameOf(email.doc, c.path);
  const spots = (list: Declined[]) => new Set(list.map(where)).size;
  const left = [
    d.declined.length ? `${spots(d.declined)} could not be fixed and kept the template’s copy.` : '',
    d.flagged.length ? `${spots(d.flagged)} stayed in the draft for you to check.` : '',
    d.stopped ? `The writer stopped early. ${d.stopped}` : '',
  ].filter(Boolean);
  const marks: Mark[] = caught.flatMap((c, i) => {
    const p = placeOf(c.path);
    return p ? [{ ...p, n: i + 1, tone: 'stop' as const, label: `Correction ${i + 1}` }] : [];
  });
  const [set, setSet] = useState(false);
  const done = useCallback(() => setSet(true), []);
  const skip = () => {
    frame.current?.getAnimations().forEach((a) => a.finish());
    done();
  };
  const frame = useRef<Document | null>(null);
  // The words that were put right light up as their marks land.
  useEffect(() => {
    if (!set || calm()) return;
    for (const m of marks) {
      if (m.elementId) {
        frame.current
          ?.querySelector(`[data-g-el="${m.moduleId}:${m.elementId}"]`)
          ?.animate(
            [
              { backgroundColor: '#b5f3d0', boxShadow: '0 0 0 6px #b5f3d0' },
              { backgroundColor: '#b5f3d000', boxShadow: '0 0 0 6px #b5f3d000' },
            ],
            { duration: 1600, easing: 'ease-in' },
          );
      }
    }
  }, [set]); // eslint-disable-line react-hooks/exhaustive-deps -- the marks do not change after the draft arrives
  // Any key ends the assembly. Nothing on this screen waits for it.
  useEffect(() => {
    if (set) return;
    const k = () => {
      frame.current?.getAnimations().forEach((a) => a.finish());
      setSet(true);
    };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [set]);
  const rows = (
    <ol className="space-y-6">
      {caught.map((c, i) => (
        <li
          key={i}
          className={set ? 'motion-safe:animate-pop' : ''}
          style={{ animationDelay: `${i * 110}ms` }}
        >
          <ChangeRow
            key={String(set)}
            n={i + 1}
            // Crossing something out says it is gone. Copy that stayed in the draft is not.
            {...(typeof c.attempted === 'string' && !check.has(same(c)) ? { before: c.attempted } : {})}
            {...(typeof c.allowed === 'string' ? { after: c.allowed } : {})}
            why={c.message}
            where={`${where(c)}${kept.has(same(c)) ? '. Kept the template’s copy.' : check.has(same(c)) ? '. Still in the draft, so check it.' : ''}`}
          />
        </li>
      ))}
    </ol>
  );
  return (
    <div className="flex flex-col-reverse lg:grid lg:min-h-screen lg:grid-cols-[minmax(0,1fr)_29rem]">
      <title>Your draft is ready · Galley</title>
      <section aria-label="First proof" className="relative overflow-hidden bg-desk px-10 pt-12 pb-20 max-sm:px-6">
        {page.html ? (
          <Canvas
            title="Draft preview"
            html={page.html}
            width={640}
            fit
            marks={set ? marks : []}
            onSet={done}
            onDoc={(x) => {
              frame.current = x;
            }}
          />
        ) : (
          <Loading error={page.error} what="Pulling the first proof" />
        )}
        {page.html && !set && (
          <Button small className="absolute top-3 right-4 z-10 motion-reduce:hidden" onClick={skip}>
            Skip
          </Button>
        )}
      </section>
      <div className="bg-sheet shadow-lift">
        <div className="bg-deep px-9 pt-12 pb-9 text-white max-lg:px-6 max-lg:pt-8 max-sm:px-5">
          <h1 className="text-[2.75rem] leading-[1.05] max-sm:text-4xl">Your draft is ready</h1>
          <p className="mt-4 text-lg font-medium">{email.name}</p>
          <p className="text-sm text-mint">{[library, email.lang].filter(Boolean).join(', ')}</p>
          <div className="mt-6">
            <LinkButton href={`/emails/${email.id}`} look="mint">
              Open draft
            </LinkButton>
          </div>
        </div>
        <div className="space-y-6 p-9 max-lg:p-6 max-sm:p-5">
          <p>
            {rounds.length > 0 &&
              `${wrote} ${wrote === 1 ? 'piece' : 'pieces'} of copy written in ${rounds.length} ${
                rounds.length === 1 ? 'pass' : 'passes'
              }. `}
            Check every fact against the brief before you request review.
          </p>
          {caught.length > 0 ? (
            <div data-testid="ai-caught">
              <h2 className="title mb-5 text-2xl">What was sent back</h2>
              {rows}
              <p className="mt-6 flex items-start gap-2 border-t border-line pt-4 text-sm">
                {left.length ? (
                  <>
                    <Icon n="alert" className="mt-0.5 text-stop" />
                    <span>{left.join(' ')}</span>
                  </>
                ) : (
                  <>
                    <Icon n="check" className="mt-0.5 text-go" />
                    All of these were rewritten and now pass.
                  </>
                )}
              </p>
            </div>
          ) : (
            <Note tone="go">Nothing the writer tried had to be sent back.</Note>
          )}
        </div>
      </div>
    </div>
  );
}
