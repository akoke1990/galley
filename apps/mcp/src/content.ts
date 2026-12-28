import { elementsOf, type Doc, type Element, type ElementPatch, type ModuleInstance, type RichBlock } from '@galley/ast';
import { RichBlock as RichBlockSchema } from '@galley/ast';
import * as z from 'zod/v4';

export const ELEMENT_TYPES = ['text', 'button', 'image', 'divider', 'table', 'custom', 'accordion', 'carousel', 'form'] as const;
const fields = {
  text: z.string().optional().describe('Plain copy for a text element or button label. Lines become paragraphs, "- " and "1. " lines become real lists, and the first line keeps the slot\'s heading.'),
  content: z.array(RichBlockSchema).optional().describe('Rich text blocks for a text element, for bold, links or mixed blocks. Use instead of text.'),
  imageContent: z.object({ source_url: z.string().max(2048).optional().describe('A gallery image `url` or `src`, or a public https link'), alt: z.string().optional(), decorative: z.boolean().optional() }).strict().optional(),
  link: z.object({ url: z.string() }).strict().optional().describe('Destination of a button or image. For links inside text use content.'),
  style: z.object({ color: z.string().optional(), background: z.string().optional(), fontSize: z.number().optional(), align: z.enum(['left', 'center', 'right']).optional(), radius: z.number().optional(), thickness: z.number().optional(), lineHeight: z.number().optional() }).strict().optional(),
  visibility: z.enum(['visible', 'hidden']).optional(),
  variables: z.record(z.string(), z.string()).optional().describe('Custom elements only: values by variable key. Markup is never writable.'),
  table: z.object({ caption: z.string().optional(), headers: z.array(z.string()).optional(), rows: z.array(z.array(z.string())).optional() }).strict().optional(),
  items: z.array(z.object({ title: z.string(), body: z.string() })).optional().describe('Accordion items'),
  url_tracking_parameters: z.record(z.string(), z.string()).optional(),
  url_tracking_disabled: z.boolean().optional(),
};
export const PositionedElement = z.object({ position: z.number().int().min(1), type: z.enum(ELEMENT_TYPES), ...fields }).strict();
export const IdElement = z.object({ id: z.number().int(), type: z.enum(ELEMENT_TYPES), ...fields }).strict();
export const SegmentElement = z.object({ elementInstanceId: z.number().int(), elementType: z.enum(ELEMENT_TYPES), ...fields }).strict();
type Fields = Omit<z.infer<typeof IdElement>, 'id' | 'type'>;

/** Turns plain copy into real structure, following the shape already in the slot. */
export function textBlocks(text: string, current?: RichBlock[]): RichBlock[] {
  const out: RichBlock[] = [], first = current?.[0], lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const head = /^(#{1,3}) (.+)$/.exec(line), bullet = /^[-*•] +(.+)$/.exec(line), num = /^\d+[.)] +(.+)$/.exec(line), last = out.at(-1);
    if (head) out.push({ type: 'heading', level: head[1]!.length as 1 | 2 | 3, runs: [{ text: head[2]! }] });
    else if (bullet || num) {
      const ordered = !bullet, item = [{ text: (bullet ?? num)![1]! }];
      if (last?.type === 'list' && last.ordered === ordered) last.items.push(item); else out.push({ type: 'list', ordered, items: [item] });
    } else if (i === 0 && first?.type === 'heading') out.push({ type: 'heading', level: first.level, runs: [{ text: line }] });
    else out.push({ type: 'paragraph', runs: [{ text: line }] });
  }
  return out.length ? out : [{ type: 'paragraph', runs: [{ text: '' }] }];
}

/** Gallery links and asset ids point at the same stored image. */
export function assetSrc(url: string, apiUrl: string): string | null {
  if (/^asset:[A-Za-z0-9_-]+$/.test(url)) return url;
  return url.startsWith(`${apiUrl}/a/`) && /^[A-Za-z0-9_-]+$/.test(url.slice(apiUrl.length + 3)) ? `asset:${url.slice(apiUrl.length + 3)}` : null;
}
export interface Converted { patch: ElementPatch; upload?: { url: string; alt?: string }; notes: string[] }
/** Maps tool fields to an element patch. What it can't express is noted, never dropped silently. */
export function toPatch(el: Element, type: string, f: Fields, apiUrl: string): Converted | { mismatch: string } {
  if (el.type !== type) return { mismatch: `This element is a ${el.type}, not a ${type}. Read the email again.` };
  const patch: Record<string, unknown> = {}, notes: string[] = [];
  let upload: Converted['upload'];
  if (f.content && el.type === 'text') patch.content = f.content;
  else if (f.text !== undefined && el.type === 'text') patch.content = textBlocks(f.text, el.content);
  else if (f.text !== undefined && el.type === 'button') patch.label = f.text;
  else if (f.text !== undefined || f.content) notes.push(`A ${el.type} has no text to set.`);
  if (f.imageContent) {
    if (el.type !== 'image') notes.push(`A ${el.type} has no image to set.`);
    else {
      if (f.imageContent.alt !== undefined) patch.alt = f.imageContent.alt;
      if (f.imageContent.decorative !== undefined) patch.decorative = f.imageContent.decorative;
      if (f.imageContent.source_url) { const src = assetSrc(f.imageContent.source_url, apiUrl); if (src) patch.src = src; else upload = { url: f.imageContent.source_url }; }
    }
  }
  if (f.link) { if (el.type === 'button' || el.type === 'image') patch.url = f.link.url; else notes.push('Links inside text go in content, on the words they belong to.'); }
  if (f.style) patch.style = f.style;
  if (f.visibility) patch.visible = f.visibility === 'visible';
  if (f.variables) patch.variables = f.variables;
  if (f.table) Object.assign(patch, f.table);
  if (f.items) patch.items = f.items;
  if (f.url_tracking_parameters) patch.tracking = f.url_tracking_parameters;
  if (f.url_tracking_disabled !== undefined) patch.trackingDisabled = f.url_tracking_disabled;
  return { patch: patch as ElementPatch, ...(upload ? { upload } : {}), notes };
}

/** Markup never leaves the API through this server. Custom elements show their variables only. */
const noMarkup = (el: Element) => { if (el.type !== 'custom') return el; const { html: _h, ...rest } = el; return rest; };
export const rawDoc = (doc: Doc) => ({ ...doc, modules: doc.modules.map((m) => ({ ...m, rows: m.rows.map((r) => ({ columns: r.columns.map((c) => ({ ...c, elements: c.elements.map(noMarkup) })) })) })) });

/** Compact and lossless: repeated styles and rules are listed once and referred to by key. */
export function planOf(doc: Doc, emailId: string | null) {
  const table = (prefix: string) => { const keys = new Map<string, string>(), out: Record<string, unknown> = {}; return { out, key(v: object | undefined) { if (!v || !Object.keys(v).length) return undefined; const j = JSON.stringify(v); let k = keys.get(j); if (!k) { k = `${prefix}${keys.size + 1}`; keys.set(j, k); out[k] = v; } return k; } }; };
  const styles = table('s'), rules = table('g');
  const element = (el: Element, position: number) => {
    const { guardrails, visible, style, ...rest } = noMarkup(el) as Element & { style?: object };
    return { position, ...rest, ...(styles.key(style) ? { style: styles.key(style) } : {}), ...(rules.key(guardrails) ? { guardrails: rules.key(guardrails) } : {}), ...(guardrails.hideable || !visible ? { visibility: visible ? 'visible' : 'hidden' } : {}) };
  };
  const modules = doc.modules.map((m: ModuleInstance, i) => {
    let n = 0;
    return {
      position: i + 1, id: m.id, key: m.key, name: m.name, role: m.role, version: m.version, ...(m.variation ? { variation: m.variation } : {}), ...(m.backgrounds ? { backgrounds_allowed: m.backgrounds } : {}), ...(styles.key(m.style) ? { style: styles.key(m.style) } : {}),
      rows: m.rows.map((r) => ({ columns: r.columns.map((c) => ({ width: c.width, elements: c.elements.map((e) => element(e, ++n)) })) })),
      ...(m.dynamic ? { dynamic: { dynamicElementId: emailId ? dynamicId(emailId, m.dynamic.id) : m.dynamic.id, segmentSet: { id: m.dynamic.set.id, name: m.dynamic.set.name }, segments: m.dynamic.set.segments.map((s) => { const v = m.dynamic!.versions.find((x) => x.segmentId === s.id); return { segmentId: s.id, segmentName: s.name, fallback: s.condition === null, hidden: v?.hidden ?? false, overrides: v?.overrides ?? {} }; }) } } : {}),
    };
  });
  return { modules, styleProfiles: styles.out, guardrailProfiles: rules.out };
}
/** Dynamic ids repeat between emails, so the public id carries the email with it. */
export const dynamicId = (emailId: string, id: string) => `${emailId}:${id}`;
export const splitDynamicId = (id: string) => { const i = id.indexOf(':'); return i > 0 ? { emailId: id.slice(0, i), id: id.slice(i + 1) } : null; };
export const byId = (doc: Doc, moduleId: number, elementId: number) => { const m = doc.modules.find((x) => x.id === moduleId); return { m, el: m && elementsOf(m).find((e) => e.id === elementId) }; };
