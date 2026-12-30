import { createHash } from 'node:crypto';
import type { Doc, Element, ElementPatch, ModuleDef, ModuleInstance, RichBlock, Run } from './schema.js';

/** Key-sorted JSON: the only serialization used for hashing (approvals, audit chain). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** Approvals bind to this value: any edit changes it and voids earlier sign-offs. */
export const contentHash = (doc: Doc) => sha256(canonicalJson(doc));

export const runsText = (runs: Run[]) => runs.map((r) => r.text).join('');
export const richText = (blocks: RichBlock[]) =>
  blocks.map((b) => (b.type === 'list' ? b.items.map(runsText).join('\n') : runsText(b.runs))).join('\n');
export const p = (text: string): RichBlock => ({ type: 'paragraph', runs: [{ text }] });
export const h = (level: 1 | 2 | 3, text: string): RichBlock => ({ type: 'heading', level, runs: [{ text }] });

/** All human-readable copy in an element, for length, term and voice checks. */
export function elementText(el: Element): string {
  switch (el.type) {
    case 'text': return richText(el.content);
    case 'button': return el.label;
    case 'image': return el.alt;
    case 'table': return [el.caption, ...el.headers, ...el.rows.flat()].join('\n');
    case 'custom': return el.variables.filter((v) => v.type === 'text').map((v) => v.value).join('\n');
    case 'accordion': return el.items.map((i) => `${i.title}\n${i.body}`).join('\n');
    case 'carousel': return el.slides.map((s) => `${s.alt}\n${s.caption ?? ''}`).join('\n');
    case 'form': return [el.submitLabel, ...el.fields.map((f) => f.label), el.consent ?? ''].join('\n');
    case 'divider':
    case 'spacer': return '';
    case 'social': return el.links.map((l) => l.label ?? '').filter(Boolean).join('\n');
    case 'callout': return [el.eyebrow ?? '', el.metric, el.body].filter(Boolean).join('\n');
    case 'video': return [el.alt, el.playLabel ?? ''].filter(Boolean).join('\n');
  }
}

export const elementsOf = (m: Pick<ModuleInstance, 'rows'>): Element[] => m.rows.flatMap((r) => r.columns.flatMap((c) => c.elements));
export const findModule = (doc: Doc, id: number) => doc.modules.find((m) => m.id === id);
export const findElement = (m: ModuleInstance, id: number) => elementsOf(m).find((e) => e.id === id);

/** Canonical personalization tag: {{first_name|there}}. The part after the bar is the fallback. Each part can match in only one way, so long text can't stall it. */
export const TAG = /\{\{\s*([A-Za-z_][\w.]*)\s*(?:\|(?:\s*([^{}\s]+(?:\s+[^{}\s]+)*))?\s*)?\}\}/g;
/** Each character that would start a sending platform's own template code. Copy that contains one must reach the inbox as text, never run. */
export const PLATFORM_CODE = /\{(?=[{%$#])|%(?=%)|(?<=%)%|%(?=recipient\b|(?:\w+_)?unsubscribe_)|\$(?=[{!a-zA-Z])|#(?=(?:set|if|else|elseif|end|foreach|include|parse|evaluate|macro|define|stop)\b)/g;

/** Merge a patch into an element. Governance must have vetted the patch first. */
export function mergePatch(el: Element, patch: ElementPatch): Element {
  const { style, variables, ...rest } = patch;
  const next = { ...el, ...rest } as Element;
  if (style && 'style' in el) (next as { style: object }).style = { ...el.style, ...style };
  if (variables && next.type === 'custom') next.variables = next.variables.map((v) => (variables[v.key] === undefined ? v : { ...v, value: variables[v.key]! }));
  return next;
}
export const mapElements = (m: ModuleInstance, fn: (e: Element) => Element): ModuleInstance => ({
  ...m,
  rows: m.rows.map((r) => ({ columns: r.columns.map((c) => ({ ...c, elements: c.elements.map(fn) })) })),
});

export const nextModuleId = (doc: Doc) => Math.max(0, ...doc.modules.map((m) => m.id)) + 1;
export function instantiate(def: ModuleDef, id: number): ModuleInstance {
  const { key, version, name, role, backgrounds, style, rows } = structuredClone(def);
  return { id, key, version, name, role, style, rows, ...(backgrounds ? { backgrounds } : {}) };
}
