import { PERSON_PHOTO, PERSON_URL, elementText, mergePatch, type Channel, richText, type BrandBook, type Doc, type Element, type ElementPatch, type LibraryConfig, type ModuleDef, type ModuleInstance, type RichBlock, type TrackingParam } from '@galley/ast';
import type { Declined } from './errors.js';
import { prohibitedTerms } from './voice.js';

export interface PolicyContext { brand: BrandBook; library: LibraryConfig; modules: ModuleDef[]; /** What kind of document is being checked. Details about a person are allowed in signatures only. */ channel?: Channel }
const g = (rule: string, path: string, message: string, attempted?: unknown, allowed?: unknown): Declined => ({ code: 'GUARDRAIL_VIOLATION', rule, path, message, attempted, allowed });
export const locked = (path: string, message: string): Declined => ({ code: 'LOCKED_CONTENT', rule: 'locked', path, message });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const TOKEN = /\{\{[^}]+\}\}/g;
/** Links the email platform fills in at send time, such as unsubscribe. */
export const SYSTEM_URL = /^\{\{system\.(unsubscribe|view_in_browser)\}\}$/;

export function checkUrl(url: string, path: string, el: Element, ctx: PolicyContext): Declined[] {
  if (url === '') return [];
  if (/^(mailto|tel):/i.test(url) || SYSTEM_URL.test(url)) return [];
  if (ctx.channel === 'signature' && PERSON_URL.test(url)) return [];
  let u: URL;
  try { u = new URL(url.replace(TOKEN, 'token')); } catch { return [g('url-invalid', path, `"${url}" is not a valid absolute URL.`, url)]; }
  if (u.protocol !== 'https:') return [g('url-insecure', path, 'Links must use https.', url)];
  // A token in the host would let the destination escape the allowlist at send time.
  const host = /^https:\/\/([^/?#]*)/i.exec(url)?.[1] ?? '';
  if (new RegExp(TOKEN.source).test(host) || u.username) return [g('url-host-token', path, 'The link host must be a fixed domain.', url)];
  const domains = el.guardrails.allowedDomains?.length ? el.guardrails.allowedDomains : ctx.brand.allowedDomains;
  return domains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`)) ? [] : [g('link-domain', path, `Links to ${u.hostname} are not allowed here.`, u.hostname, domains)];
}

export function imageAllowed(src: string, ctx: PolicyContext): boolean {
  if (/^asset:[A-Za-z0-9_-]+$/.test(src) || (ctx.channel === 'signature' && src === PERSON_PHOTO)) return true;
  try { const u = new URL(src); return u.protocol === 'https:' && ctx.brand.allowedDomains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`)); } catch { return false; }
}

export function checkTracking(values: Record<string, string>, level: 'campaign' | 'link', path: string, lib: LibraryConfig): { ok: Record<string, string>; declined: Declined[] } {
  const ok: Record<string, string> = {}, declined: Declined[] = [];
  for (const [k, v] of Object.entries(values)) {
    const at = `${path}.${k}`;
    const def: TrackingParam | undefined = lib.tracking.enabled ? lib.tracking.params.find((x) => x.key === k && x.level === level) : undefined;
    if (!def) declined.push(g('tracking-unknown', at, `This library does not define ${level} tracking parameter "${k}".`, k, lib.tracking.params.filter((x) => x.level === level).map((x) => x.key)));
    else if (v === '' && def.required) declined.push(g('tracking-required', at, `"${k}" is required and cannot be cleared.`));
    else if (v !== '' && def.allowed && !def.allowed.includes(v)) declined.push(g('tracking-value', at, `"${v}" is not an accepted value for ${k}.`, v, def.allowed));
    else if (v !== '' && def.pattern && !new RegExp(`^(?:${def.pattern})$`).test(v)) declined.push(g('tracking-value', at, `"${v}" does not match the required format for ${k}.`, v, def.pattern));
    else ok[k] = v;
  }
  return { ok, declined };
}

const TYPE_FIELDS: Record<Element['type'], readonly string[]> = {
  text: ['content', 'style', 'visible'],
  button: ['label', 'url', 'tracking', 'trackingDisabled', 'style', 'visible'],
  image: ['src', 'alt', 'decorative', 'width', 'height', 'bytes', 'url', 'tracking', 'trackingDisabled', 'style', 'visible'],
  divider: ['style', 'visible'],
  table: ['caption', 'headers', 'rows', 'style', 'visible'],
  custom: ['variables', 'visible'],
  accordion: ['items', 'style', 'visible'],
  carousel: ['slides', 'style', 'visible'],
  form: ['submitLabel', 'style', 'visible'],
};
const TYPE_STYLES: Record<Element['type'], readonly string[]> = {
  text: ['color', 'fontSize', 'align', 'lineHeight'], button: ['color', 'background', 'fontSize', 'align', 'radius'], image: ['align', 'radius'], divider: ['color', 'thickness'],
  table: ['color', 'fontSize', 'align', 'lineHeight'], custom: [], accordion: ['color', 'fontSize'], carousel: ['color', 'fontSize'], form: ['color', 'background', 'fontSize'],
};

/**
 * Vets a patch field by field against locks, element guardrails and the Brand Book.
 * Returns only the parts that may be applied, plus a reason for each part that may not.
 */
export function vetPatch(el: Element, patch: ElementPatch, path: string, ctx: PolicyContext): { patch: ElementPatch; declined: Declined[] } {
  if (el.guardrails.locked) return { patch: {}, declined: [locked(path, `${el.name ?? 'This element'} is locked and cannot be edited.`)] };
  const declined: Declined[] = [], ok: Record<string, unknown> = {}, r = el.guardrails;
  const palette = ctx.brand.palette.map((c) => c.hex);
  const text = (value: string, field: string, max = r.maxChars): boolean => {
    const at = `${path}.${field}`, found: Declined[] = [];
    if (max && value.length > max) found.push(g('max-chars', at, `${value.length} characters; the limit is ${max}.`, value.length, max));
    if (r.minChars && value.length < r.minChars) found.push(g('min-chars', at, `${value.length} characters; the minimum is ${r.minChars}.`, value.length, r.minChars));
    found.push(...prohibitedTerms(value, ctx.brand, at));
    declined.push(...found);
    return !found.length;
  };
  const color = (hex: string, field: string, subset?: string[]): boolean => {
    const allowed = subset?.length ? subset : palette;
    if (allowed.some((c) => same(c, hex))) return true;
    declined.push(g('off-palette', `${path}.${field}`, `${hex} is outside the approved palette.`, hex, allowed));
    return false;
  };
  const url = (v: string, field: string): boolean => { const d = checkUrl(v, `${path}.${field}`, el, ctx); declined.push(...d); return !d.length; };

  for (const [key, value] of Object.entries(patch) as [keyof ElementPatch, never][]) {
    if (value === undefined) continue;
    const at = `${path}.${key}`;
    if (!TYPE_FIELDS[el.type].includes(key)) { declined.push(g('field-not-editable', at, `"${key}" cannot be set on a ${el.type}.`)); continue; }
    switch (key) {
      case 'content': {
        const blocks = value as RichBlock[], runs = blocks.flatMap((b) => (b.type === 'list' ? b.items.flat() : b.runs));
        let good = text(richText(blocks), 'content');
        for (const run of runs) {
          if (run.color && !color(run.color, 'content.color', r.colors)) good = false;
          if (run.link) {
            if (r.allowLinks === false) { declined.push(g('links-not-allowed', at, 'Links are not allowed in this text.')); good = false; }
            else if (!url(run.link.url, 'content.link')) good = false;
            if (run.link.tracking) { const t = checkTracking(run.link.tracking, 'link', `${at}.tracking`, ctx.library); declined.push(...t.declined); if (t.declined.length) good = false; }
          }
        }
        if (good) ok.content = blocks;
        break;
      }
      case 'label': case 'submitLabel': case 'caption': if (text(value, key)) ok[key] = value; break;
      case 'alt':
        if (r.requireAlt && !(value as string).trim() && !(patch.decorative ?? (el.type === 'image' && el.decorative))) declined.push(g('alt-required', at, 'This image needs alternative text.'));
        else if (text(value, 'alt', 250)) ok.alt = value;
        break;
      case 'decorative':
        if (value && r.requireAlt) declined.push(g('alt-required', at, 'This image must keep alternative text, so it cannot be marked decorative.'));
        else ok.decorative = value;
        break;
      case 'url': if (url(value, 'url')) ok.url = value; break;
      case 'src': if (imageAllowed(value, ctx)) ok.src = value; else declined.push(g('image-source', at, 'Images must come from the asset library or an approved domain.', value)); break;
      case 'headers': if (text((value as string[]).join('\n'), key)) ok[key] = value; break;
      case 'rows': if (text((value as string[][]).flat().join('\n'), key)) ok[key] = value; break;
      case 'items': if (text((value as { title: string; body: string }[]).map((i) => `${i.title}\n${i.body}`).join('\n'), key)) ok[key] = value; break;
      case 'slides': {
        const slides = value as { src: string; alt: string; caption?: string }[];
        let good = text(slides.map((s) => `${s.alt}\n${s.caption ?? ''}`).join('\n'), key);
        if (slides.some((s) => !imageAllowed(s.src, ctx))) { declined.push(g('image-source', at, 'Images must come from the asset library or an approved domain.')); good = false; }
        if (good) ok[key] = slides;
        break;
      }
      case 'variables': {
        if (el.type !== 'custom') break;
        const vars: Record<string, string> = {};
        for (const [k, v] of Object.entries(value as Record<string, string>)) {
          const def = el.variables.find((x) => x.key === k), vp = `${at}.${k}`;
          if (!def) declined.push(g('variable-unknown', vp, `There is no variable "${k}".`, k, el.variables.map((x) => x.key)));
          else if (!def.editable) declined.push(locked(vp, `${def.label} is locked and cannot be edited.`));
          else if (def.type === 'select' && !def.options?.includes(v)) declined.push(g('variable-option', vp, `"${v}" is not an option for ${def.label}.`, v, def.options));
          else if (def.type === 'color' ? !color(v, `variables.${k}`, r.colors) : def.type === 'url' ? !url(v, `variables.${k}`) : !text(v, `variables.${k}`, def.maxChars)) continue;
          else vars[k] = v;
        }
        if (Object.keys(vars).length) ok.variables = vars;
        break;
      }
      case 'tracking': {
        const t = checkTracking(value, 'link', at, ctx.library);
        declined.push(...t.declined);
        if (Object.keys(t.ok).length) ok.tracking = { ...('tracking' in el ? el.tracking : {}), ...t.ok };
        break;
      }
      case 'trackingDisabled':
        if (value && ctx.library.tracking.params.some((x) => x.required)) declined.push(g('tracking-required', at, 'This library requires tracking on every link.'));
        else ok.trackingDisabled = value;
        break;
      case 'visible': if (value || r.hideable) ok.visible = value; else declined.push(g('not-hideable', at, `${el.name ?? 'This element'} must stay visible.`)); break;
      case 'style': {
        const style: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as object)) {
          if (v === undefined) continue;
          if (!TYPE_STYLES[el.type].includes(k)) declined.push(g('field-not-editable', `${at}.${k}`, `"${k}" cannot be set on a ${el.type}.`));
          else if (k === 'color' ? color(v, 'style.color', r.colors) : k === 'background' ? color(v, 'style.background', r.backgrounds) : true) {
            if (k === 'fontSize' && r.fontSizes?.length && !r.fontSizes.includes(v)) declined.push(g('font-size', `${at}.fontSize`, `${v}px is not an approved size.`, v, r.fontSizes));
            else style[k] = v;
          }
        }
        if (Object.keys(style).length) ok.style = style;
        break;
      }
      default: ok[key] = value;
    }
  }
  return { patch: ok as ElementPatch, declined };
}

/** Audits finished content without a patch. Used at QA time so imported, older or seeded content can't skip the rules. */
export function auditElement(el: Element, path: string, ctx: PolicyContext): Declined[] {
  if (el.type === 'divider' || !el.visible) return [];
  const own: Element = { ...el, guardrails: { ...el.guardrails, locked: false } } as Element;
  const p: Record<string, unknown> = {};
  for (const f of TYPE_FIELDS[el.type]) if (!['visible', 'variables', 'trackingDisabled'].includes(f)) p[f] = (el as unknown as Record<string, unknown>)[f];
  if (el.type === 'custom') p.variables = Object.fromEntries(el.variables.filter((v) => v.editable).map((v) => [v.key, v.value]));
  if (el.type === 'image' && !el.decorative) delete p.decorative;
  for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
  // Admin-authored style values such as button width are not writer-settable; only audit writer-settable ones.
  if (p.style) p.style = Object.fromEntries(Object.entries(p.style as object).filter(([k]) => TYPE_STYLES[el.type].includes(k)));
  const found = vetPatch(own, p as ElementPatch, path, ctx).declined;
  return el.guardrails.locked ? found.filter((d) => d.rule !== 'prohibited-term' && d.rule !== 'max-chars') : found;
}
export { mergePatch, elementText };
export type { Doc, ModuleInstance };
