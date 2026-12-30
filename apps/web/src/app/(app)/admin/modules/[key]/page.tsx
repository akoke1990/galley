'use client';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import type { Element, Guardrails, ModuleDef, SocialLink, SocialNetwork } from '@galley/ast';
import { api, post, useData } from '@/lib/api';
import { elementsOf } from '@/lib/doc';
import type { Library, LibraryBrief, ModuleRow } from '@/lib/types';
import { same, useLeaveWarning } from '@/lib/unsaved';
import { Canvas } from '@/ui/builder/canvas';
import { ImagePicker } from '@/ui/builder/images';
import { RichEditor } from '@/ui/builder/rich';
import { ELEMENT_TYPES, newElement } from '@/ui/elements';
import { Icon, type IconName } from '@/ui/icons';
import {
  Button,
  Check,
  Field,
  IconButton,
  Loading,
  Menu,
  Modal,
  Note,
  Panel,
  Picker,
  SaveDock,
  Segmented,
  Select,
  Tag,
  Text,
  useAction,
  useConfirm,
  useToast,
} from '@/ui/kit';
import { Cell, Rows, csv } from '@/ui/lists';
import { Page } from '@/ui/shell';

export default function ModulePage() {
  const { key } = useParams<{ key: string }>();
  const { data, error, reload } = useData<ModuleRow[]>('/v1/modules');
  const row = data?.find((m) => m.key === key);
  const def = row?.draft ?? row?.published;
  if (!data) return <Page title="Module"><Loading error={error} /></Page>;
  if (!row || !def) return <Page title="Module not found"><p>It may have been renamed.</p></Page>;
  return <Editor key={key} row={row} def={def} reload={reload} />;
}

const TYPES: Record<string, string> = {
  text: 'Text',
  select: 'Choice',
  color: 'Color',
  url: 'Link',
  email: 'Email',
  tel: 'Phone',
  checkbox: 'Checkbox',
};
const named = (value: string) => ({ value, label: TYPES[value] ?? value });

const SOCIAL_NETWORKS: { value: SocialNetwork; label: string }[] = [
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'x', label: 'X / Twitter' },
  { value: 'github', label: 'GitHub' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'website', label: 'Website' },
];
const ALIGN_OPTIONS = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];
const ICON_SIZES = [16, 20, 24, 28, 32, 40];
const RADIUS_OPTIONS = [0, 4, 8, 12, 16, 24];
const SIGNATURE_ELEMENTS: Element['type'][] = ['text', 'image', 'button', 'divider', 'spacer', 'social'];

function Editor({ row, def, reload }: { row: ModuleRow; def: ModuleDef; reload: () => Promise<unknown> }) {
  const [m, setM] = useState(def);
  const [sel, setSel] = useState<number | null>(elementsOf(def)[0]?.id ?? null);
  const [pub, setPub] = useState(false);
  const [phone, setPhone] = useState(false);
  const [dark, setDark] = useState(false);
  const libs = useData<LibraryBrief[]>('/v1/libraries').data;
  const home = row.libraries[0]?.id ?? libs?.[0]?.id;
  const lib = useData<Library>(home ? `/v1/libraries/${home}` : null).data;
  const { busy, run } = useAction();
  const confirm = useConfirm();
  const toast = useToast();
  const [html, setHtml] = useState<{ html?: string; error?: string }>({});
  const body = JSON.stringify(m);
  // The server numbers versions, and publishing sets the update policy, so neither one is an edit.
  const next: ModuleDef = { ...m, version: def.version, updatePolicy: def.updatePolicy };
  const dirty = !same(next, def);
  useLeaveWarning(dirty);

  useEffect(() => {
    if (!home) return;
    let on = true;
    const t = setTimeout(
      () =>
        void post<{ html: string }>('/v1/modules/preview', {
          module: JSON.parse(body) as ModuleDef,
          library_id: home,
        }).then(
          (r) => on && setHtml({ html: r.html }),
          (e: Error) => on && setHtml((h) => ({ ...h, error: e.message })),
        ),
      350,
    );
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [body, home]);

  const els = elementsOf(m);
  const el = els.find((e) => e.id === sel);
  // Never a number an earlier version used, or an email's old copy could land in the new slot.
  const nextId = Math.max(row.last_element_id, ...els.map((e) => e.id)) + 1;
  const set = (p: Partial<ModuleDef>) => setM((x) => ({ ...x, ...p }));
  const setEl = (id: number, f: (e: Element) => Element | null) =>
    setM((x) => ({
      ...x,
      rows: x.rows.map((r) => ({
        columns: r.columns.map((c) => ({
          ...c,
          elements: c.elements.flatMap((e) => {
            const n = e.id === id ? f(e) : e;
            return n ? [n] : [];
          }),
        })),
      })),
    }));
  const setCol = (ri: number, ci: number, f: (l: Element[]) => Element[]) =>
    setM((x) => ({
      ...x,
      rows: x.rows.map((r, i) =>
        i === ri
          ? { columns: r.columns.map((c, j) => (j === ci ? { ...c, elements: f(c.elements) } : c)) }
          : r,
      ),
    }));

  const moveBetweenCols = (ri: number, fromCi: number, ei: number, toCi: number) => {
    setM((x) => ({
      ...x,
      rows: x.rows.map((r, i) => {
        if (i !== ri) return r;
        const moving = r.columns[fromCi]?.elements[ei];
        if (!moving || !r.columns[toCi]) return r;
        return {
          columns: r.columns.map((c, j) => {
            if (j === fromCi) return { ...c, elements: c.elements.filter((_, k) => k !== ei) };
            if (j === toCi) return { ...c, elements: [...c.elements, moving] };
            return c;
          }),
        };
      }),
    }));
  };

  const duplicateEl = (ri: number, ci: number, ei: number, source: Element) => {
    const id = nextId;
    const copy = structuredClone(source);
    copy.id = id;
    if (copy.name) copy.name = `${copy.name} copy`;
    setCol(ri, ci, (l) => [...l.slice(0, ei + 1), copy, ...l.slice(ei + 1)]);
    setSel(id);
  };

  // Live Brand Book compliance check (spacing scale + palette).
  const compliance = useMemo(() => {
    if (!lib) return { tone: 'go' as const, label: 'On-brand', icon: 'check' as IconName };
    const scale = lib.brand.spacing;
    const palette = new Set(lib.brand.palette.map((p) => p.hex.toLowerCase()));
    const offSpacing =
      scale.length > 0 &&
      ((m.style.paddingY !== undefined && m.style.paddingY !== 0 && !scale.includes(m.style.paddingY)) ||
        (m.style.paddingX !== undefined && m.style.paddingX !== 0 && !scale.includes(m.style.paddingX)) ||
        els.some((e) => e.type === 'spacer' && !scale.includes(e.height)));
    if (offSpacing) return { tone: 'wait' as const, label: 'Spacing check', icon: 'alert' as IconName };

    const usedColors: string[] = [];
    if (m.style.background) usedColors.push(m.style.background);
    for (const e of els) {
      if ('style' in e && e.style) {
        const s = e.style as Record<string, unknown>;
        for (const k of ['color', 'background', 'accentColor', 'buttonColor']) {
          if (typeof s[k] === 'string') usedColors.push(s[k] as string);
        }
      }
    }
    const offColor = palette.size > 0 && usedColors.some((c) => !palette.has(c.toLowerCase()));
    if (offColor) return { tone: 'wait' as const, label: 'Color check', icon: 'alert' as IconName };
    return { tone: 'go' as const, label: 'On-brand', icon: 'check' as IconName };
  }, [lib, m, els]);

  const allowedTypes = useMemo(
    () =>
      ELEMENT_TYPES.filter(
        ([t]) =>
          (!m.channels.includes('signature') || SIGNATURE_ELEMENTS.includes(t)) &&
          ((m.channels.includes('landing_page') && !m.channels.includes('email')) ||
            !['accordion', 'carousel', 'form'].includes(t)),
      ),
    [m.channels],
  );

  const save = () =>
    run('save', async () => {
      const saved = await post<ModuleDef>('/v1/modules', next);
      // Anything typed while it was saving stays, and still counts as unsaved.
      setM((x) => (x === m ? saved : x));
      await reload();
      toast('Draft saved. Marketers see no change until you publish.', 'go');
    });

  return (
    <Page
      title={m.name}
      lead={
        row.draft
          ? `Draft of version ${def.version}. ${row.published ? `Version ${row.published.version} is live.` : 'Not live yet.'}`
          : `Version ${def.version} is live. Saving starts a new draft.`
      }
    >
      <div className="touch grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-5">
          <Panel
            title="Preview"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone={compliance.tone} icon={compliance.icon}>
                  {compliance.label}
                </Tag>
                <Tag tone="plain">
                  {els.length} {els.length === 1 ? 'element' : 'elements'}
                </Tag>
                {lib && <span className="text-xs text-soft max-sm:hidden">In {lib.name}</span>}
                <Segmented
                  label="Preview width"
                  value={phone ? 'mobile' : 'desktop'}
                  onChange={(v) => setPhone(v === 'mobile')}
                  options={[
                    { value: 'desktop', label: 'Desktop (600px)', icon: 'desktop', hideLabel: true },
                    { value: 'mobile', label: 'Mobile (375px)', icon: 'phone', hideLabel: true },
                  ]}
                />
                <IconButton icon="moon" label="Dark mode" on={dark} onClick={() => setDark((d) => !d)} />
              </div>
            }
          >
            {html.error && (
              <div className="mb-3">
                <Note tone="stop" role="alert">
                  {html.error}
                </Note>
              </div>
            )}
            <div className="overflow-hidden rounded-xl bg-desk p-5 max-sm:p-3">
              {html.html ? (
                <Canvas
                  title={`${m.name} preview`}
                  html={html.html}
                  width={phone ? 375 : 600}
                  dark={dark}
                  fit
                />
              ) : (
                <Loading />
              )}
            </div>
          </Panel>

          <Panel title="Layout">
            <div className="space-y-3">
              {m.rows.map((r, ri) => (
                <div key={ri} className="space-y-2 rounded-ctl border border-line p-2.5">
                  <div className="flex gap-2 max-sm:flex-col">
                    {r.columns.map((c, ci) => (
                      <div
                        key={ci}
                        style={{ flexGrow: c.width, flexBasis: 0 }}
                        className="min-w-0 space-y-1.5 rounded-lg bg-well p-2"
                      >
                        {r.columns.length > 1 && (
                          <p className="px-1 text-xs font-medium text-soft">
                            Col {ci + 1} · {c.width}%
                          </p>
                        )}
                        {c.elements.map((e, ei) => {
                          const title = e.name ?? e.type;
                          return (
                            <div
                              key={e.id}
                              className={`flex flex-wrap items-center gap-1 rounded-lg border bg-sheet px-1.5 py-1 ${
                                sel === e.id ? 'border-act ring-1 ring-act' : 'border-line'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setSel(e.id)}
                                aria-pressed={sel === e.id}
                                className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-0.5 text-left text-sm"
                              >
                                <Icon n={e.type as IconName} size={14} className="text-soft" />
                                <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                                {e.guardrails.locked && <Tag tone="wait">Locked</Tag>}
                              </button>
                              <div className="flex shrink-0 items-center">
                                <IconButton
                                  icon="up"
                                  label={`Move ${title} up`}
                                  disabled={ei === 0}
                                  className="!size-7"
                                  onClick={() =>
                                    setCol(ri, ci, (l) => {
                                      const n = [...l];
                                      [n[ei - 1], n[ei]] = [n[ei]!, n[ei - 1]!];
                                      return n;
                                    })
                                  }
                                />
                                <IconButton
                                  icon="down"
                                  label={`Move ${title} down`}
                                  disabled={ei === c.elements.length - 1}
                                  className="!size-7"
                                  onClick={() =>
                                    setCol(ri, ci, (l) => {
                                      const n = [...l];
                                      [n[ei], n[ei + 1]] = [n[ei + 1]!, n[ei]!];
                                      return n;
                                    })
                                  }
                                />
                                {r.columns.length > 1 && (
                                  <>
                                    <IconButton
                                      icon="left"
                                      label={`Move ${title} left`}
                                      disabled={ci === 0}
                                      className="!size-7"
                                      onClick={() => moveBetweenCols(ri, ci, ei, ci - 1)}
                                    />
                                    <IconButton
                                      icon="right"
                                      label={`Move ${title} right`}
                                      disabled={ci === r.columns.length - 1}
                                      className="!size-7"
                                      onClick={() => moveBetweenCols(ri, ci, ei, ci + 1)}
                                    />
                                  </>
                                )}
                                <IconButton
                                  icon="copy"
                                  label={`Duplicate ${title}`}
                                  className="!size-7"
                                  onClick={() => duplicateEl(ri, ci, ei, e)}
                                />
                              </div>
                            </div>
                          );
                        })}
                        <Menu
                          label={`Add to row ${ri + 1}, column ${ci + 1}`}
                          items={allowedTypes.map(([t, label]) => ({
                            label,
                            icon: t,
                            run: () => {
                              setCol(ri, ci, (l) => [...l, newElement(t, nextId)]);
                              setSel(nextId);
                            },
                          }))}
                        >
                          Add
                        </Menu>
                      </div>
                    ))}
                  </div>
                  <Button
                    small
                    look="quiet"
                    disabled={m.rows.length < 2}
                    onClick={() => set({ rows: m.rows.filter((_, i) => i !== ri) })}
                  >
                    Remove row
                  </Button>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ['Full width', [100]],
                    ['Two columns', [50, 50]],
                    ['One third, two thirds', [33, 67]],
                    ['Three columns', [34, 33, 33]],
                  ] as [string, number[]][]
                ).map(([l, w]) => (
                  <Button
                    key={l}
                    small
                    onClick={() =>
                      set({
                        rows: [...m.rows, { columns: w.map((width) => ({ width, elements: [] })) }],
                      })
                    }
                  >
                    Add row: {l.toLowerCase()}
                  </Button>
                ))}
              </div>
            </div>
          </Panel>
        </div>

        <div className="space-y-5">
          {el && (
            <Panel
              title={
                <span className="flex items-center gap-2">
                  <Icon n={el.type as IconName} className="text-soft" />
                  <span>{el.name ?? el.type}</span>
                </span>
              }
              action={
                <Button
                  small
                  look="quiet"
                  disabled={els.length < 2}
                  onClick={() => {
                    setEl(el.id, () => null);
                    setSel(null);
                  }}
                >
                  Remove
                </Button>
              }
            >
              <ElementRules key={el.id} el={el} lib={lib} email={m.channels.includes('email')} onChange={(f) => setEl(el.id, f)} />
            </Panel>
          )}

          <Panel title="Module">
            <div className="space-y-4">
              <Text label="Name" value={m.name} onChange={(e) => set({ name: e.target.value })} />
              <Text label="Category" value={m.category} onChange={(e) => set({ category: e.target.value })} />
              <Field
                label="When to use it"
                hint="Marketers see this, and assistants use it to match a brief"
              >
                {(a) => (
                  <textarea
                    {...a}
                    rows={3}
                    className="field"
                    value={m.rationale}
                    onChange={(e) => set({ rationale: e.target.value })}
                  />
                )}
              </Field>
              <Select
                label="Place"
                value={m.role}
                onChange={(role) => set({ role: role as ModuleDef['role'] })}
                options={[
                  { value: 'content', label: 'Content' },
                  { value: 'header', label: 'Header' },
                  { value: 'footer', label: 'Footer' },
                ]}
              />
              <fieldset className="flex flex-wrap gap-4">
                <legend className="mb-1 text-sm font-semibold">Works in</legend>
                {(
                  [
                    ['email', 'Email'],
                    ['landing_page', 'Landing pages'],
                    ['signature', 'Signatures'],
                  ] as const
                ).map(([c, l]) => (
                  <Check
                    key={c}
                    label={l}
                    checked={m.channels.includes(c)}
                    onChange={(on) => {
                      const n = on ? [...m.channels, c] : m.channels.filter((x) => x !== c);
                      if (n.length) set({ channels: n });
                    }}
                  />
                ))}
              </fieldset>
              <div className="grid grid-cols-2 gap-3">
                <Space
                  label="Space above and below"
                  value={m.style.paddingY ?? 24}
                  scale={lib?.brand.spacing ?? []}
                  onChange={(paddingY) => set({ style: { ...m.style, paddingY } })}
                />
                <Space
                  label="Space at the sides"
                  value={m.style.paddingX ?? 32}
                  scale={lib?.brand.spacing ?? []}
                  onChange={(paddingX) => set({ style: { ...m.style, paddingX } })}
                />
              </div>
              {lib && (
                <>
                  <Swatches
                    lib={lib}
                    label="Background"
                    value={m.style.background ? [m.style.background] : []}
                    onChange={(v) => set({ style: { ...m.style, background: v.at(-1) } })}
                  />
                  <Swatches
                    lib={lib}
                    label="Backgrounds marketers can choose"
                    value={m.backgrounds ?? []}
                    onChange={(v) => set({ backgrounds: v.length ? v : undefined })}
                  />
                  {lib.brand.variations.length > 0 && (
                    <fieldset>
                      <legend className="mb-1 text-sm font-semibold">Styles it supports</legend>
                      <div className="space-y-1">
                        {lib.brand.variations.map((v) => (
                          <Check
                            key={v.key}
                            label={v.name}
                            checked={m.variations.includes(v.key)}
                            onChange={(on) =>
                              set({
                                variations: on
                                  ? [...m.variations, v.key]
                                  : m.variations.filter((x) => x !== v.key),
                              })
                            }
                          />
                        ))}
                      </div>
                    </fieldset>
                  )}
                </>
              )}
            </div>
          </Panel>

          {row.libraries.length > 0 && (
            <Panel title="Used in">
              <ul className="space-y-1">
                {row.libraries.map((l) => (
                  <li key={l.id} className="flex items-center justify-between">
                    {l.name}
                    <Button
                      small
                      look="quiet"
                      busy={busy === l.id}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Remove ${m.name} from ${l.name}?`,
                            body: 'Campaigns that already use it keep it.',
                            yes: 'Remove it',
                          })
                        ) {
                          void run(l.id, async () => {
                            await api('DELETE', `/v1/libraries/${l.id}/modules/${m.key}`);
                            await reload();
                          });
                        }
                      }}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>

      <div className="touch contents">
        <SaveDock dirty={dirty} note={row.draft ? 'Draft saved. Marketers see it once you publish.' : 'This version is live.'}>
          <Button look={dirty ? 'main' : 'plain'} busy={busy === 'save'} disabled={!dirty} onClick={() => void save()}>
            Save draft
          </Button>
          <Button look={dirty ? 'plain' : 'main'} disabled={dirty || !row.draft} onClick={() => setPub(true)}>
            Publish
          </Button>
        </SaveDock>
      </div>

      <Publish
        open={pub}
        onClose={() => setPub(false)}
        row={row}
        libs={libs ?? []}
        onDone={async () => {
          setPub(false);
          toast('Published.', 'go');
          await reload();
        }}
      />
    </Page>
  );
}

function Publish({
  open,
  onClose,
  row,
  libs,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  row: ModuleRow;
  libs: LibraryBrief[];
  onDone: () => Promise<void>;
}) {
  const [policy, setPolicy] = useState<'mandatory' | 'optional'>(row.draft?.updatePolicy ?? 'optional');
  const [ids, setIds] = useState<string[]>([]);
  const { busy, run } = useAction();
  const rest = libs.filter((l) => !row.libraries.some((x) => x.id === l.id));
  return (
    <Modal open={open} onClose={onClose} title={`Publish version ${row.draft?.version}`}>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-semibold">Campaigns that use the current version</legend>
        {(
          [
            ['optional', 'Can update when their owner chooses'],
            ['mandatory', 'Must update before they can be reviewed'],
          ] as const
        ).map(([v, l]) => (
          <label key={v} className="flex gap-2">
            <input
              type="radio"
              name="policy"
              className="accent-act"
              checked={policy === v}
              onChange={() => setPolicy(v)}
            />
            {l}
          </label>
        ))}
      </fieldset>
      {rest.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="mb-1 text-sm font-semibold">Also add to</legend>
          {rest.map((l) => (
            <Check
              key={l.id}
              label={l.name}
              checked={ids.includes(l.id)}
              onChange={(on) => setIds(on ? [...ids, l.id] : ids.filter((x) => x !== l.id))}
            />
          ))}
        </fieldset>
      )}
      <Button
        look="main"
        busy={!!busy}
        onClick={() =>
          void run('p', async () => {
            await post(`/v1/modules/${row.key}/publish`, { update_policy: policy, library_ids: ids });
            await onDone();
          })
        }
      >
        Publish
      </Button>
    </Modal>
  );
}

function Swatches({
  lib,
  label,
  value,
  onChange,
}: {
  lib: Library;
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const on = (h: string) => value.some((x) => x.toLowerCase() === h.toLowerCase());
  return (
    <fieldset>
      <legend className="text-sm font-semibold">{label}</legend>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {lib.brand.palette.map((p) => (
          <button
            key={p.hex}
            type="button"
            title={p.name}
            aria-label={`${label}: ${p.name}`}
            aria-pressed={on(p.hex)}
            onClick={() =>
              onChange(
                on(p.hex)
                  ? value.filter((x) => x.toLowerCase() !== p.hex.toLowerCase())
                  : [...value, p.hex],
              )
            }
            className={`size-7 rounded-full border ${
              on(p.hex) ? 'ring-2 ring-act ring-offset-2' : 'border-edge'
            }`}
            style={{ background: p.hex }}
          />
        ))}
      </div>
    </fieldset>
  );
}

function ElementRules({
  el,
  lib,
  email,
  onChange,
}: {
  el: Element;
  lib?: Library;
  /** Links such as unsubscribe exist only in email. */
  email: boolean;
  onChange: (f: (e: Element) => Element) => void;
}) {
  const g = el.guardrails;
  const [pick, setPick] = useState(false);
  const rule = (p: Partial<Guardrails>) =>
    onChange(
      (e) =>
        ({
          ...e,
          guardrails: Object.fromEntries(
            Object.entries({ ...e.guardrails, ...p }).filter(
              ([k, v]) => v !== undefined && (v !== false || k === 'allowLinks') && !(Array.isArray(v) && !v.length),
            ),
          ),
        }) as Element,
    );
  const num = (s: string) => (s ? Number(s) : undefined);
  const put = (p: object) => onChange((e) => ({ ...e, ...p }) as Element);

  const words = ['text', 'button', 'form', 'callout'].includes(el.type);
  const linked = ['text', 'button', 'image', 'social', 'video'].includes(el.type);
  const params = useMemo(() => lib?.config.tracking.params ?? [], [lib]);
  const spacerScale = useMemo(() => {
    const brandSteps = (lib?.brand.spacing ?? []).filter((n) => n >= 4 && n <= 160);
    return brandSteps.length ? brandSteps : [8, 12, 16, 24, 32, 48, 64];
  }, [lib]);

  const colorRuleLabel =
    el.type === 'divider'
      ? 'Line colors allowed'
      : el.type === 'social'
        ? 'Icon colors allowed'
        : el.type === 'video'
          ? 'Play button colors allowed'
          : el.type === 'callout'
            ? 'Text and accent colors allowed'
            : 'Text colors allowed';

  const showColorRule = !!lib && !['custom', 'image', 'spacer'].includes(el.type);
  const showBgRule = !!lib && ['button', 'form', 'callout'].includes(el.type);

  return (
    <div className="space-y-4">
      <Text label="Label for marketers" value={el.name ?? ''} onChange={(e) => put({ name: e.target.value })} />

      {el.type === 'text' && (
        <Field label="Starting copy">
          {() => <RichEditor label="Starting copy" channel={email ? 'email' : 'landing_page'} value={el.content} onDraft={(content) => put({ content })} onChange={(content) => put({ content })} />}
        </Field>
      )}

      {el.type === 'button' && (
        <>
          <Text label="Starting text" value={el.label} onChange={(e) => put({ label: e.target.value })} />
          <Text label="Starting link" value={el.url} onChange={(e) => put({ url: e.target.value })} />
        </>
      )}

      {el.type === 'image' && (
        <>
          <Button onClick={() => setPick(true)}>
            {el.src ? 'Replace starting image' : 'Choose starting image'}
          </Button>
          <ImagePicker
            open={pick}
            onClose={() => setPick(false)}
            onPick={(i) => {
              setPick(false);
              put({ src: i.src, alt: i.alt, width: i.width, height: i.height, bytes: i.bytes });
            }}
          />
          <Text
            label="Starting alternative text"
            value={el.alt}
            onChange={(e) => put({ alt: e.target.value })}
          />
        </>
      )}

      {el.type === 'spacer' && (
        <Space
          label="Starting height"
          value={el.height}
          scale={spacerScale}
          allowZero={false}
          onChange={(height) => put({ height })}
        />
      )}

      {el.type === 'social' && (
        <div className="space-y-3.5">
          <div className="space-y-2.5">
            <p className="text-sm font-semibold">Starting links</p>
            {el.links.map((lk: SocialLink, i: number) => (
              <fieldset key={i} className="space-y-2 rounded-xl border border-line bg-well/50 p-3">
                <legend className="sr-only">Social link {i + 1}</legend>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-soft">Link {i + 1}</span>
                  <Button
                    small
                    look="quiet"
                    disabled={el.links.length <= 1}
                    onClick={() => put({ links: el.links.filter((_, n) => n !== i) })}
                  >
                    Remove
                  </Button>
                </div>
                <Select
                  label="Network"
                  value={lk.network}
                  onChange={(network) =>
                    put({
                      links: el.links.map((x, n) =>
                        n === i
                          ? {
                              ...x,
                              network: network as SocialNetwork,
                              label: x.label || SOCIAL_NETWORKS.find((sn) => sn.value === network)?.label,
                            }
                          : x,
                      ),
                    })
                  }
                  options={SOCIAL_NETWORKS}
                />
                <Text
                  label="URL"
                  type="url"
                  value={lk.url}
                  onChange={(e) =>
                    put({ links: el.links.map((x, n) => (n === i ? { ...x, url: e.target.value } : x)) })
                  }
                />
                <Text
                  label="Label"
                  value={lk.label ?? ''}
                  onChange={(e) =>
                    put({ links: el.links.map((x, n) => (n === i ? { ...x, label: e.target.value } : x)) })
                  }
                />
              </fieldset>
            ))}
            <Button
              small
              icon="plus"
              disabled={el.links.length >= 10}
              onClick={() =>
                put({
                  links: [
                    ...el.links,
                    {
                      network: 'website' as SocialNetwork,
                      url: lib?.brand.allowedDomains[0] ? `https://${lib.brand.allowedDomains[0]}` : 'https://',
                      label: 'Website',
                    },
                  ],
                })
              }
            >
              Add social link
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Alignment"
              value={el.style.align ?? 'left'}
              onChange={(align) => put({ style: { ...el.style, align: align as 'left' | 'center' | 'right' } })}
              options={ALIGN_OPTIONS}
            />
            <Select
              label="Icon size"
              value={String(el.style.iconSize ?? 20)}
              onChange={(v) => put({ style: { ...el.style, iconSize: Number(v) } })}
              options={[...new Set([...ICON_SIZES, el.style.iconSize ?? 20])]
                .sort((a, b) => a - b)
                .map((n) => ({ value: String(n), label: `${n} px` }))}
            />
          </div>
          {lib && (
            <Swatches
              lib={lib}
              label="Starting icon color"
              value={el.style.color ? [el.style.color] : []}
              onChange={(v) => put({ style: { ...el.style, color: v.at(-1) } })}
            />
          )}
        </div>
      )}

      {el.type === 'callout' && (
        <div className="space-y-3.5">
          <Text
            label="Starting eyebrow"
            value={el.eyebrow ?? ''}
            onChange={(e) => put({ eyebrow: e.target.value })}
          />
          <Text
            label="Starting metric / highlight"
            value={el.metric}
            onChange={(e) => put({ metric: e.target.value })}
          />
          <Field label="Starting body">
            {(a) => (
              <textarea
                {...a}
                rows={3}
                className="field"
                value={el.body}
                onChange={(e) => put({ body: e.target.value })}
              />
            )}
          </Field>
          {lib && (
            <>
              <Swatches
                lib={lib}
                label="Starting background"
                value={el.style.background ? [el.style.background] : []}
                onChange={(v) => put({ style: { ...el.style, background: v.at(-1) } })}
              />
              <Swatches
                lib={lib}
                label="Starting accent color"
                value={el.style.accentColor ? [el.style.accentColor] : []}
                onChange={(v) => put({ style: { ...el.style, accentColor: v.at(-1) } })}
              />
              <Swatches
                lib={lib}
                label="Starting text color"
                value={el.style.color ? [el.style.color] : []}
                onChange={(v) => put({ style: { ...el.style, color: v.at(-1) } })}
              />
            </>
          )}
          <Select
            label="Corner radius"
            value={String(el.style.radius ?? 8)}
            onChange={(v) => put({ style: { ...el.style, radius: Number(v) } })}
            options={[...new Set([...RADIUS_OPTIONS, el.style.radius ?? 8])]
              .sort((a, b) => a - b)
              .map((n) => ({ value: String(n), label: n === 0 ? 'Square (0 px)' : `${n} px` }))}
          />
        </div>
      )}

      {el.type === 'video' && (
        <div className="space-y-3.5">
          {el.thumbnailSrc && !el.thumbnailSrc.startsWith('{{') && (
            <div className="grid place-items-center rounded-xl bg-desk p-3">
              <img
                src={el.thumbnailSrc.startsWith('asset:') ? `/api/a/${el.thumbnailSrc.slice(6)}` : el.thumbnailSrc}
                alt=""
                className="max-h-32 max-w-full rounded-md"
              />
            </div>
          )}
          <Button onClick={() => setPick(true)}>
            {el.thumbnailSrc ? 'Replace starting thumbnail' : 'Choose starting thumbnail'}
          </Button>
          <ImagePicker
            open={pick}
            onClose={() => setPick(false)}
            onPick={(i) => {
              setPick(false);
              put({
                thumbnailSrc: i.src,
                width: i.width,
                height: i.height,
                ...(!el.alt && i.alt ? { alt: i.alt } : {}),
              });
            }}
          />
          <Text
            label="Starting video URL"
            type="url"
            value={el.videoUrl}
            onChange={(e) => put({ videoUrl: e.target.value })}
          />
          <Text
            label="Starting alternative text"
            value={el.alt}
            onChange={(e) => put({ alt: e.target.value })}
          />
          <Text
            label="Starting play label"
            value={el.playLabel ?? ''}
            onChange={(e) => put({ playLabel: e.target.value })}
          />
          {lib && (
            <Swatches
              lib={lib}
              label="Play button color"
              value={el.style.buttonColor ? [el.style.buttonColor] : []}
              onChange={(v) => put({ style: { ...el.style, buttonColor: v.at(-1) } })}
            />
          )}
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Alignment"
              value={el.style.align ?? 'center'}
              onChange={(align) => put({ style: { ...el.style, align: align as 'left' | 'center' | 'right' } })}
              options={ALIGN_OPTIONS}
            />
            <Select
              label="Corner radius"
              value={String(el.style.radius ?? 8)}
              onChange={(v) => put({ style: { ...el.style, radius: Number(v) } })}
              options={[...new Set([...RADIUS_OPTIONS, el.style.radius ?? 8])]
                .sort((a, b) => a - b)
                .map((n) => ({ value: String(n), label: n === 0 ? 'Square (0 px)' : `${n} px` }))}
            />
          </div>
        </div>
      )}

      {el.type === 'custom' && (
        <>
          <Field
            label="HTML"
            hint="Write {{key}} where a value goes. Marketers can only change the values."
          >
            {(a) => (
              <textarea
                {...a}
                rows={8}
                className="field font-mono text-xs"
                value={el.html}
                onChange={(e) => put({ html: e.target.value })}
              />
            )}
          </Field>
          <Rows
            label="Value"
            list={el.variables}
            blank={{ key: '', label: '', type: 'text' as const, value: '', editable: true }}
            onChange={(variables) => put({ variables })}
          >
            {(v, on) => (
              <>
                <Cell label="Key" className="w-24 font-mono" value={v.key} onChange={(key) => on({ key })} />
                <Cell label="Label" className="w-32" value={v.label} onChange={(label) => on({ label })} />
                <Picker
                  label="Type"
                  className="!w-28"
                  value={v.type}
                  onChange={(x) => on({ type: x as typeof v.type })}
                  options={['text', 'select', 'color', 'url'].map(named)}
                />
                <Cell label="Starting value" className="w-36" value={v.value} onChange={(value) => on({ value })} />
                {v.type === 'select' && (
                  <Cell
                    label="Choices, separated by commas"
                    className="w-full"
                    value={(v.options ?? []).join(', ')}
                    onChange={(x) => on({ options: csv(x) })}
                  />
                )}
              </>
            )}
          </Rows>
        </>
      )}

      {el.type === 'form' && (
        <>
          <Text label="Send answers to" value={el.action} onChange={(e) => put({ action: e.target.value })} />
          <Text
            label="Button text"
            value={el.submitLabel}
            onChange={(e) => put({ submitLabel: e.target.value })}
          />
          <Rows
            label="Field"
            min={1}
            list={el.fields}
            blank={{ name: '', label: '', type: 'text' as const, required: false }}
            onChange={(fields) => put({ fields })}
          >
            {(f, on) => (
              <>
                <Cell label="Name" className="w-24 font-mono" value={f.name} onChange={(name) => on({ name })} />
                <Cell label="Label" className="w-32" value={f.label} onChange={(label) => on({ label })} />
                <Picker
                  label="Type"
                  className="!w-32"
                  value={f.type}
                  onChange={(x) => on({ type: x as typeof f.type })}
                  options={['text', 'email', 'tel', 'select', 'checkbox'].map(named)}
                />
                <Check label="Required" checked={f.required} onChange={(required) => on({ required })} />
              </>
            )}
          </Rows>
        </>
      )}

      <fieldset className="space-y-3 border-t border-line pt-4">
        <legend className="sr-only">Rules</legend>
        <h3 className="font-semibold">Rules</h3>
        <Check
          label="Lock. Nobody can change this in a campaign."
          checked={!!g.locked}
          onChange={(locked) => rule({ locked })}
        />
        {!g.locked && (
          <>
            <Check
              label="Marketers may hide it"
              checked={!!g.hideable}
              onChange={(hideable) => rule({ hideable })}
            />
            {words && (
              <div className="grid grid-cols-2 gap-3">
                <Text
                  label="Fewest characters"
                  type="number"
                  min={0}
                  value={g.minChars ?? ''}
                  onChange={(e) => rule({ minChars: num(e.target.value) })}
                />
                <Text
                  label="Most characters"
                  type="number"
                  min={1}
                  value={g.maxChars ?? ''}
                  onChange={(e) => rule({ maxChars: num(e.target.value) })}
                />
              </div>
            )}
            {el.type === 'text' && (
              <>
                <Check
                  label="No links in this text"
                  checked={g.allowLinks === false}
                  onChange={(no) => rule({ allowLinks: no ? (false as const) : undefined })}
                />
                <Text
                  label="Sizes, in pixels"
                  hint="Separate with commas. Empty allows the standard sizes."
                  defaultValue={(g.fontSizes ?? []).join(', ')}
                  onBlur={(e) =>
                    rule({ fontSizes: csv(e.target.value).map(Number).filter((n) => n > 7) })
                  }
                />
              </>
            )}
            {(el.type === 'image' || el.type === 'video') && (
              <Check
                label="Alternative text is required"
                checked={!!g.requireAlt}
                onChange={(requireAlt) => rule({ requireAlt })}
              />
            )}
            {linked && (
              <Text
                label="Links may only point to"
                hint="Separate domains with commas. Empty follows the Brand Book."
                defaultValue={(g.allowedDomains ?? []).join(', ')}
                onBlur={(e) => rule({ allowedDomains: csv(e.target.value) })}
              />
            )}
            {(el.type === 'button' || el.type === 'image' || el.type === 'video') && params.length > 0 && (
              <fieldset>
                <legend className="mb-1 text-sm font-semibold">Tracking it must carry</legend>
                <div className="flex flex-wrap gap-3">
                  {params.map((p) => (
                    <Check
                      key={p.key}
                      label={p.key}
                      checked={!!g.requiredTracking?.includes(p.key)}
                      onChange={(on) =>
                        rule({
                          requiredTracking: on
                            ? [...(g.requiredTracking ?? []), p.key]
                            : (g.requiredTracking ?? []).filter((x) => x !== p.key),
                        })
                      }
                    />
                  ))}
                </div>
              </fieldset>
            )}
            {showColorRule && (
              <Swatches
                lib={lib}
                label={colorRuleLabel}
                value={g.colors ?? []}
                onChange={(colors) => rule({ colors })}
              />
            )}
            {showBgRule && (
              <Swatches
                lib={lib}
                label="Fill colors allowed"
                value={g.backgrounds ?? []}
                onChange={(backgrounds) => rule({ backgrounds })}
              />
            )}
            {(showColorRule || showBgRule) && (
              <p className="text-xs text-soft">
                With no colors chosen, the whole Brand Book palette is allowed.
              </p>
            )}
          </>
        )}
      </fieldset>
    </div>
  );
}

/** Only the Brand Book's spacing steps are offered. A value from before the scale changed stays visible until it is replaced. */
function Space({
  label,
  value,
  scale,
  onChange,
  allowZero = true,
}: {
  label: string;
  value: number;
  scale: number[];
  onChange: (n: number) => void;
  allowZero?: boolean;
}) {
  const steps = [...new Set([...(allowZero ? [0] : []), ...scale, value])].sort((a, b) => a - b);
  return (
    <Select
      label={label}
      value={String(value)}
      onChange={(v) => onChange(Number(v))}
      options={steps.map((n) => ({
        value: String(n),
        label:
          n === 0
            ? 'None'
            : `${n} px${scale.length && !scale.includes(n) ? ' (not on the scale)' : ''}`,
      }))}
    />
  );
}
