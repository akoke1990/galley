import { PERSON_PHOTO, PERSON_URL, TAG, elementText, elementsOf, mergePatch, type Channel, richText, type BrandBook, type Doc, type Element, type ElementPatch, type EventBadge, type GmailAnnotation, type LibraryConfig, type ModuleDef, type ModuleInstance, type RichBlock, type SocialLink, type TrackingParam } from '@galley/ast';
import type { Declined } from './errors.js';
import { prohibitedTerms } from './voice.js';

export interface PolicyContext { brand: BrandBook; library: LibraryConfig; modules: ModuleDef[]; /** What kind of document is being checked. Details about a person are allowed in signatures only. */ channel?: Channel }
const g = (rule: string, path: string, message: string, attempted?: unknown, allowed?: unknown): Declined => ({ code: 'GUARDRAIL_VIOLATION', rule, path, message, attempted, allowed });
export const locked = (path: string, message: string): Declined => ({ code: 'LOCKED_CONTENT', rule: 'locked', path, message });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const TOKEN = /\{\{[^{}]+\}\}/g;
/** Links the email platform fills in at send time, such as unsubscribe. */
export const SYSTEM_URL = /^\{\{system\.(unsubscribe|view_in_browser)\}\}$/;

/** A secure address on one of these domains. Personalization may follow the host, never sit in it. */
function checkAddress(url: string, path: string, domains: readonly string[], where = 'here'): Declined[] {
  let u: URL;
  try { u = new URL(url.replace(TOKEN, 'token')); } catch { return [g('url-invalid', path, `"${url}" is not a valid absolute URL.`, url)]; }
  if (u.protocol !== 'https:') return [g('url-insecure', path, 'Links must use https.', url)];
  // A token in the host would let the destination escape the allowlist at send time.
  const host = /^https:\/\/([^/?#]*)/i.exec(url)?.[1] ?? '';
  if (new RegExp(TOKEN.source).test(host) || u.username) return [g('url-host-token', path, 'The link host must be a fixed domain.', url)];
  return domains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`)) ? [] : [g('link-domain', path, `Links to ${u.hostname} are not allowed ${where}.`, u.hostname, domains)];
}
const domainsFor = (el: Element, ctx: PolicyContext) => (el.guardrails.allowedDomains?.length ? el.guardrails.allowedDomains : ctx.brand.allowedDomains);
export function checkUrl(url: string, path: string, el: Element, ctx: PolicyContext): Declined[] {
  if (url === '' || /^(mailto|tel):/i.test(url) || SYSTEM_URL.test(url)) return [];
  return ctx.channel === 'signature' && PERSON_URL.test(url) ? [] : checkAddress(url, path, domainsFor(el, ctx));
}

export const imageAllowed = (src: string, ctx: PolicyContext) => !imageFault(src, ctx);
/** Why a picture's address can't be used. */
export function imageFault(src: string, ctx: PolicyContext): string | undefined {
  if (/^asset:[A-Za-z0-9_-]+$/.test(src) || (ctx.channel === 'signature' && src === PERSON_PHOTO)) return;
  if (CODE.test(src)) return 'This picture address holds code that a sending platform would run. Upload the picture instead.';
  try { const u = new URL(src); if (u.protocol === 'https:' && ctx.brand.allowedDomains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))) return; } catch { /* not an address */ }
  return 'Images must come from the asset library or an approved domain.';
}

/** What a writer may change around a section. `null` removes it. */
export interface StyleChange { background?: string | null; backgroundImage?: string | null; backgroundSize?: 'cover' | 'contain' | null; borderColor?: string | null; borderRadius?: number | null }
const STYLE_KEYS = ['background', 'backgroundImage', 'backgroundSize', 'borderColor', 'borderRadius'] as const;

/** Vets a section's color, picture and border. Returns the parts that may be applied, plus a reason for each part that may not. */
export function vetStyle(m: ModuleInstance, change: StyleChange, ctx: PolicyContext): { ok: StyleChange; declined: Declined[] } {
  const at = `modules.${m.id}.style`, colors = m.backgrounds ?? [], palette = ctx.brand.palette.map((c) => c.hex), ok: StyleChange = {}, declined: Declined[] = [];
  // A locked background locks everything drawn around the section too. A picture or a border over it would undo the lock. Signatures are laid out by whoever designs them.
  const open = ctx.channel === 'signature' || colors.length > 0;
  for (const k of STYLE_KEYS) {
    const v = change[k], path = `${at}.${k}`;
    if (v === undefined) continue;
    if (k === 'background' && !colors.length) declined.push(locked(path, `The background of ${m.name} is locked.`));
    else if (!open) declined.push(locked(path, `The background and border of ${m.name} are locked.`));
    else if (k === 'background' && v && !colors.some((c) => same(c, String(v)))) declined.push(g('off-palette', path, `${v} is outside the approved palette for ${m.name}.`, v, colors));
    else if (k === 'backgroundImage' && v && imageFault(String(v), ctx)) declined.push(g('image-source', path, imageFault(String(v), ctx)!, v));
    else if (k === 'borderColor' && v && !palette.some((c) => same(c, String(v)))) declined.push(g('off-palette', path, `${v} is outside the approved Brand Book palette.`, v, palette));
    else Object.assign(ok, { [k]: v });
  }
  return { ok, declined };
}
/** Audits a section's style as it stands. What its module is published with always passes. */
export function auditStyle(m: ModuleInstance, ctx: PolicyContext): Declined[] {
  if (ctx.channel === 'signature') return [];
  const def = ctx.modules.find((d) => d.key === m.key), changed = Object.fromEntries(STYLE_KEYS.filter((k) => m.style[k] !== def?.style[k]).map((k) => [k, m.style[k] ?? null]));
  // How an older version was published isn't known here, so only the lock can't be judged. Every other rule still holds.
  const judged = m.backgrounds?.length || def?.version === m.version ? m : { ...m, backgrounds: [m.style.background ?? ''] };
  return vetStyle(judged, changed, ctx).declined;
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

export const SOCIAL_NETWORK_HOSTS: Record<SocialLink['network'], readonly string[]> = {
  linkedin: ['linkedin.com'],
  x: ['x.com', 'twitter.com'],
  github: ['github.com'],
  youtube: ['youtube.com'],
  instagram: ['instagram.com'],
  facebook: ['facebook.com'],
  website: [],
};

function checkSocialUrl(link: SocialLink, path: string, el: Element, ctx: PolicyContext): Declined[] {
  if (ctx.channel === 'signature' && PERSON_URL.test(link.url)) return [];
  if (!link.url.trim()) return [g('url-invalid', path, 'Social links must have a valid https URL.', link.url)];
  return checkAddress(link.url, path, [...new Set([...domainsFor(el, ctx), ...SOCIAL_NETWORK_HOSTS[link.network]])], `for ${link.network}`);
}

function checkVideoUrl(url: string, path: string, el: Element, ctx: PolicyContext): Declined[] {
  if (!url.trim()) return [g('url-invalid', path, 'Video URL must be a valid absolute https URL.', url)];
  if (/^(mailto|tel):/i.test(url)) return [g('url-insecure', path, 'Video links must use https.', url)];
  return checkUrl(url, path, el, ctx);
}

const TYPE_FIELDS: Record<Element['type'], readonly string[]> = {
  text: ['content', 'style', 'visible'],
  button: ['label', 'url', 'tracking', 'trackingDisabled', 'style', 'visible'],
  image: ['src', 'alt', 'decorative', 'width', 'height', 'bytes', 'url', 'tracking', 'trackingDisabled', 'style', 'visible'],
  divider: ['style', 'visible'],
  table: ['caption', 'headers', 'rows', 'style', 'visible'],
  custom: ['variables', 'visible'],
  spacer: ['height', 'visible'],
  social: ['links', 'style', 'visible'],
  callout: ['eyebrow', 'metric', 'body', 'style', 'visible'],
  video: ['thumbnailSrc', 'videoUrl', 'alt', 'playLabel', 'width', 'height', 'tracking', 'trackingDisabled', 'style', 'visible'],
  accordion: ['items', 'style', 'visible'],
  carousel: ['slides', 'style', 'visible'],
  form: ['submitLabel', 'style', 'visible'],
};
const TYPE_STYLES: Record<Element['type'], readonly string[]> = {
  text: ['color', 'fontSize', 'align', 'lineHeight'],
  button: ['color', 'background', 'fontSize', 'align', 'radius'],
  image: ['align', 'radius'],
  divider: ['color', 'thickness'],
  table: ['color', 'fontSize', 'align', 'lineHeight'],
  custom: [],
  spacer: [],
  social: ['align', 'color', 'iconSize'],
  callout: ['color', 'background', 'accentColor', 'fontSize', 'align', 'lineHeight', 'radius'],
  video: ['align', 'radius', 'buttonColor'],
  accordion: ['color', 'fontSize'],
  carousel: ['color', 'fontSize'],
  form: ['color', 'background', 'fontSize'],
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
      case 'label': case 'submitLabel': case 'caption': case 'eyebrow': case 'metric': case 'body': case 'playLabel':
        if (text(value, key)) ok[key] = value;
        break;
      case 'alt':
        if (r.requireAlt && !(value as string).trim() && !(patch.decorative ?? (el.type === 'image' && el.decorative))) declined.push(g('alt-required', at, el.type === 'video' ? 'This video needs alternative text.' : 'This image needs alternative text.'));
        else if (text(value, 'alt', 250)) ok.alt = value;
        break;
      case 'decorative':
        if (value && r.requireAlt) declined.push(g('alt-required', at, 'This image must keep alternative text, so it cannot be marked decorative.'));
        else ok.decorative = value;
        break;
      case 'url': if (url(value, 'url')) ok.url = value; break;
      case 'videoUrl': {
        const d = checkVideoUrl(value, at, el, ctx);
        declined.push(...d);
        if (!d.length) ok.videoUrl = value;
        break;
      }
      case 'src': { const no = imageFault(value, ctx); if (no) declined.push(g('image-source', at, no, value)); else ok.src = value; break; }
      case 'thumbnailSrc': { const no = imageFault(value, ctx); if (no) declined.push(g('image-source', at, no, value)); else ok.thumbnailSrc = value; break; }
      case 'height': {
        const n = value as number;
        if (el.type === 'spacer') {
          if (n < 4 || n > 160) declined.push(g('spacing', at, `${n}px must be between 4 and 160px.`, n, ctx.brand.spacing.length ? ctx.brand.spacing : [4, 160]));
          else if (ctx.brand.spacing.length > 0 && !ctx.brand.spacing.includes(n)) declined.push(g('spacing', at, `${n}px is not an approved spacing value. Allowed values: ${ctx.brand.spacing.join(', ')}px.`, n, ctx.brand.spacing));
          else ok.height = n;
        } else {
          ok.height = n;
        }
        break;
      }
      case 'links': {
        const links = value as SocialLink[];
        let good = true;
        links.forEach((lnk, i) => {
          const lp = `${at}.${i}`;
          const ud = checkSocialUrl(lnk, `${lp}.url`, el, ctx);
          if (ud.length) { declined.push(...ud); good = false; }
          if (lnk.label !== undefined) {
            const ld = prohibitedTerms(lnk.label, ctx.brand, `${lp}.label`);
            if (r.maxChars && lnk.label.length > r.maxChars) ld.push(g('max-chars', `${lp}.label`, `${lnk.label.length} characters; the limit is ${r.maxChars}.`, lnk.label.length, r.maxChars));
            if (ld.length) { declined.push(...ld); good = false; }
          }
          if (lnk.tracking) {
            const t = checkTracking(lnk.tracking, 'link', `${lp}.tracking`, ctx.library);
            if (t.declined.length) { declined.push(...t.declined); good = false; }
          }
          if (lnk.trackingDisabled && ctx.library.tracking.params.some((x) => x.required)) {
            declined.push(g('tracking-required', `${lp}.trackingDisabled`, 'This library requires tracking on every link.'));
            good = false;
          }
        });
        if (good) ok.links = links;
        break;
      }
      case 'headers': if (text((value as string[]).join('\n'), key)) ok[key] = value; break;
      case 'rows': if (text((value as string[][]).flat().join('\n'), key)) ok[key] = value; break;
      case 'items': if (text((value as { title: string; body: string }[]).map((i) => `${i.title}\n${i.body}`).join('\n'), key)) ok[key] = value; break;
      case 'slides': {
        const slides = value as { src: string; alt: string; caption?: string }[];
        let good = text(slides.map((s) => `${s.alt}\n${s.caption ?? ''}`).join('\n'), key);
        const no = slides.map((s) => imageFault(s.src, ctx)).find(Boolean); if (no) { declined.push(g('image-source', at, no)); good = false; }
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
          else if (k === 'color' ? color(v, 'style.color', r.colors)
            : k === 'background' ? color(v, 'style.background', r.backgrounds)
            : k === 'accentColor' ? color(v, 'style.accentColor', r.colors)
            : k === 'buttonColor' ? color(v, 'style.buttonColor', r.backgrounds?.length ? r.backgrounds : r.colors)
            : true) {
            if (k === 'fontSize' && r.fontSizes?.length && !r.fontSizes.includes(v)) declined.push(g('font-size', `${at}.fontSize`, `${v}px is not an approved size.`, v, r.fontSizes));
            else if (k === 'iconSize' && (typeof v !== 'number' || !Number.isInteger(v) || v < 16 || v > 40)) declined.push(g('icon-size', `${at}.iconSize`, `${String(v)}px must be an integer between 16 and 40px.`, v, [16, 40]));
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

/** Everything a writer may have set on an element, as the patch that would set it. */
export function writerFields(el: Element): ElementPatch {
  const all = el as unknown as Record<string, unknown>, out: Record<string, unknown> = {};
  for (const f of TYPE_FIELDS[el.type]) if (all[f] !== undefined) out[f] = all[f];
  if (el.type === 'custom') out.variables = Object.fromEntries(el.variables.filter((v) => v.editable).map((v) => [v.key, v.value]));
  return out as ElementPatch;
}

/** Audits finished content without a patch. Used at QA time so imported, older or seeded content can't skip the rules. */
export function auditElement(el: Element, path: string, ctx: PolicyContext): Declined[] {
  if (el.type === 'divider' || !el.visible) return [];
  const own: Element = { ...el, guardrails: { ...el.guardrails, locked: false } } as Element, p = writerFields(el) as Record<string, unknown>;
  delete p.visible; delete p.trackingDisabled;
  if (el.type === 'image' && !el.decorative) delete p.decorative;
  // Admin-authored style values such as button width are not writer-settable; only audit writer-settable ones.
  if (p.style) p.style = Object.fromEntries(Object.entries(p.style as object).filter(([k]) => TYPE_STYLES[el.type].includes(k)));
  const found = vetPatch(own, p as ElementPatch, path, ctx).declined;
  return el.guardrails.locked ? found.filter((d) => d.rule !== 'prohibited-term' && d.rule !== 'max-chars') : found;
}

// ---------- The text version and the Gmail annotation: parts of an email that no section holds ----------
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const MARKUP = /<\/?[a-z][a-z0-9-]*(?=[\s/>])|<[!?]/i;
const CODE = /\{\{|\{%|%%|\$\{|<[#%@]|#(?:set|if|foreach|include|parse|evaluate|macro|define)\s*\(/i;
/** What a mail program turns into a link: an address with a scheme, one that starts with www, or a domain with a path. */
const ADDRESS = /\b(?:[a-z][a-z0-9+.-]{0,30}:\/\/|www\.|(?:javascript|vbscript):|data:[a-z]{1,30}\/)(?:(?![,;|)\]}'](?:https?:\/\/|www\.))[^\s<>"])+|(?<![\w@./:-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"]*/gi;
const unpunctuated = (s: string): string => { let end = s.length; while (end && `)]}>.,;:!?'"’”`.includes(s[end - 1]!)) end--; return s.slice(0, end); };

/** Checks a hand-written text version against everything the email itself must obey. `modules` are the email's sections. */
export function checkTextVersion(text: string, modules: ModuleInstance[], ctx: PolicyContext): Declined[] {
  const at = 'settings.plainTextOverride', out: Declined[] = [], plain = squash(text), els = modules.flatMap(elementsOf);
  // Locked wording may use terms that writers can't, so repeating it once is fine.
  const locked = els.flatMap((e) => (e.guardrails.locked ? elementText(e).split('\n') : e.type === 'custom' ? e.variables.filter((v) => !v.editable).map((v) => v.value) : []));
  const theirs = [...ctx.brand.disclaimers.map((d) => d.text), ...locked].map((x) => squash(x.replace(TAG, '$2'))).filter(Boolean).sort((a, b) => b.length - a.length).reduce((s, x) => s.replace(x, ' '), plain);
  out.push(...prohibitedTerms(theirs, ctx.brand, at));

  // Any domain the Brand Book or one of the email's own sections may link to.
  const domains = [...new Set([...ctx.brand.allowedDomains, ...els.flatMap((e) => [...(e.guardrails.allowedDomains ?? []), ...(e.type === 'social' ? e.links.flatMap((l) => SOCIAL_NETWORK_HOSTS[l.network]) : [])])])];
  for (const [found] of text.replace(TAG, '{{tag}}').matchAll(ADDRESS)) {
    const url = unpunctuated(found);
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) out.push(...checkAddress(url, at, domains));
    else out.push(g('url-insecure', at, `Write "${url}" as a full address that starts with https://.`, url));
  }
  if (MARKUP.test(text)) out.push(g('markup', at, 'The text version has HTML in it. Readers would see the tags, so use plain words.'));
  if (CODE.test(text.replace(TAG, ' '))) out.push(g('platform-code', at, 'The text version has template code in it. Only tags such as {{first_name|there}} are allowed.'));
  for (const d of ctx.brand.disclaimers) if (d.required && !plain.includes(squash(d.text))) out.push(g('disclaimer-missing', at, `The mandatory "${d.key}" disclaimer is missing from the text version.`, undefined, d.text));
  if (!/\{\{\s*system\.unsubscribe\s*\}\}/.test(text)) out.push(g('unsubscribe-missing', at, 'The text version has no unsubscribe link. Add {{system.unsubscribe}} where it should go.'));
  return out;
}

/** Checks the deal that Gmail shows above an email. Gmail prints the badge and code as written, so they hold plain words only. */
export function checkGmailAnnotation(a: GmailAnnotation, ctx: PolicyContext): Declined[] {
  const at = 'settings.gmailAnnotation', out: Declined[] = [], coded = (s: string) => CODE.test(s) || MARKUP.test(s);
  for (const [k, name] of [['dealBadge', 'deal badge'], ['promoCode', 'promo code']] as const) {
    const v = a[k];
    if (!v) continue;
    out.push(...prohibitedTerms(v, ctx.brand, `${at}.${k}`));
    if (coded(v) || v.search(ADDRESS) >= 0) out.push(g('plain-only', `${at}.${k}`, `The ${name} holds plain words only: no links, tags or code.`, v));
  }
  if (a.expiresAt && !(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(a.expiresAt) && !Number.isNaN(Date.parse(a.expiresAt)))) out.push(g('date-invalid', `${at}.expiresAt`, 'Write the end of the deal as a date, such as 2026-12-31.', a.expiresAt));
  if (a.logoUrl && (coded(a.logoUrl) || !imageAllowed(a.logoUrl, ctx))) out.push(g('image-source', `${at}.logoUrl`, 'Images must come from the asset library or an approved domain.', a.logoUrl));
  return out;
}

export function checkEventBadges(badges: EventBadge[], ctx: PolicyContext, basePath = 'signatureMeta.eventBadges'): Declined[] {
  const declined: Declined[] = [];
  const seen = new Set<string>();
  badges.forEach((badge, i) => {
    const bp = `${basePath}.${i}`;
    if (seen.has(badge.key)) {
      declined.push(g('duplicate-badge-key', `${bp}.key`, `Duplicate event badge key "${badge.key}".`, badge.key));
    }
    seen.add(badge.key);

    declined.push(...prohibitedTerms(badge.label, ctx.brand, `${bp}.label`));
    declined.push(...prohibitedTerms(badge.text, ctx.brand, `${bp}.text`));

    if (badge.from && badge.to && badge.from > badge.to) {
      declined.push(g('date-range', `${bp}.to`, `End date (${badge.to}) must be on or after start date (${badge.from}).`, { from: badge.from, to: badge.to }));
    }

    if (badge.url !== undefined) {
      const trimmed = badge.url.trim();
      let u: URL | null = null;
      try {
        u = new URL(trimmed.replace(TOKEN, 'token'));
      } catch {
        declined.push(g('url-invalid', `${bp}.url`, `"${badge.url}" is not a valid absolute URL.`, badge.url));
      }
      if (u) {
        if (u.protocol !== 'https:') {
          declined.push(g('url-insecure', `${bp}.url`, 'Event badge links must use https.', badge.url));
        } else {
          const host = /^https:\/\/([^/?#]*)/i.exec(trimmed)?.[1] ?? '';
          if (new RegExp(TOKEN.source).test(host) || u.username) {
            declined.push(g('url-host-token', `${bp}.url`, 'The link host must be a fixed domain.', badge.url));
          } else if (ctx.brand.allowedDomains.length > 0 && !ctx.brand.allowedDomains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))) {
            declined.push(g('link-domain', `${bp}.url`, `Links to ${u.hostname} are not allowed here.`, u.hostname, ctx.brand.allowedDomains));
          }
        }
      }
    }
  });
  return declined;
}

export { mergePatch, elementText };
export type { Doc, ModuleInstance };
