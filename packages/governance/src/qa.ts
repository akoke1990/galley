import * as cheerio from 'cheerio';
import type { AnyNode, Element as Dom } from 'domhandler';
import { PERSON_TAG, elementsOf, elementText, isLegalPart, isPersonField, type Doc, type LibraryConfig } from '@galley/ast';
import { contrast, requiredContrast } from './color.js';
import { auditReplyPart, moduleLifecycleIssues } from './ops.js';
import { auditElement, auditStyle, checkEventBadges, checkGmailAnnotation, checkTextVersion, type PolicyContext } from './policy.js';
import { evaluateVoice } from './voice.js';

export type Severity = 'block' | 'warn';
export type QaCategory = 'accessibility' | 'brand' | 'deliverability' | 'structure';
export interface QaIssue { rule: string; category: QaCategory; severity: Severity; message: string; wcag?: string; moduleId?: number; elementId?: number; location?: string; variants: string[] }
export interface QaReport { passed: boolean; issues: QaIssue[]; variantsChecked: string[]; bytes: Record<string, number>; checkedAt: string }
export interface RenderedVariant { key: string; label: string; html: string; doc: Doc }

/** Every rule, its default severity and its WCAG criterion. Libraries can override severity. */
export const QA_RULES: Record<string, { category: QaCategory; severity: Severity; title: string; wcag?: string }> = {
  'contrast': { category: 'accessibility', severity: 'block', title: 'Text contrast', wcag: '1.4.3' },
  'alt-missing': { category: 'accessibility', severity: 'block', title: 'Image alternative text', wcag: '1.1.1' },
  'alt-filename': { category: 'accessibility', severity: 'warn', title: 'Alternative text is a file name', wcag: '1.1.1' },
  'image-dimensions': { category: 'structure', severity: 'warn', title: 'Image dimensions' },
  'image-weight': { category: 'deliverability', severity: 'warn', title: 'Image weight' },
  'link-vague': { category: 'accessibility', severity: 'block', title: 'Descriptive link and button text', wcag: '2.4.4' },
  'link-empty': { category: 'accessibility', severity: 'block', title: 'Links need text', wcag: '2.4.4' },
  'link-invalid': { category: 'structure', severity: 'block', title: 'Valid link destinations' },
  'tracking-missing': { category: 'structure', severity: 'block', title: 'Required tracking parameters' },
  'lang-missing': { category: 'accessibility', severity: 'block', title: 'Document language', wcag: '3.1.1' },
  'title-missing': { category: 'accessibility', severity: 'block', title: 'Document title', wcag: '2.4.2' },
  'layout-table-role': { category: 'accessibility', severity: 'block', title: 'Layout tables are presentational', wcag: '1.3.1' },
  'data-table-headers': { category: 'accessibility', severity: 'block', title: 'Data tables have headers and a caption', wcag: '1.3.1' },
  'fake-list': { category: 'accessibility', severity: 'block', title: 'Real lists', wcag: '1.3.1' },
  'heading-order': { category: 'accessibility', severity: 'warn', title: 'Heading order', wcag: '1.3.1' },
  'form-label': { category: 'accessibility', severity: 'block', title: 'Form fields have labels', wcag: '1.3.1' },
  'duplicate-id': { category: 'accessibility', severity: 'warn', title: 'Unique ids', wcag: '4.1.2' },
  'subject-missing': { category: 'brand', severity: 'block', title: 'Subject line present' },
  'preheader-missing': { category: 'brand', severity: 'warn', title: 'Preheader present' },
  'placeholder-text': { category: 'brand', severity: 'block', title: 'No placeholder text' },
  'guardrail': { category: 'brand', severity: 'block', title: 'Brand guardrails' },
  'disclaimer-missing': { category: 'brand', severity: 'block', title: 'Mandatory disclaimers' },
  'voice': { category: 'brand', severity: 'warn', title: 'Brand voice' },
  'module-removed': { category: 'structure', severity: 'block', title: 'Modules are in the library' },
  'module-outdated': { category: 'structure', severity: 'warn', title: 'Modules are current' },
  'gmail-clip': { category: 'deliverability', severity: 'block', title: 'Gmail clipping size' },
  'spam-trigger': { category: 'deliverability', severity: 'warn', title: 'Spam triggers' },
  'unsubscribe-missing': { category: 'deliverability', severity: 'block', title: 'Unsubscribe link and postal address' },
  'signature-size': { category: 'deliverability', severity: 'block', title: 'Signature fits in Gmail' },
  'signature-person': { category: 'structure', severity: 'block', title: 'Signature names the person' },
  'signature-reply-legal': { category: 'brand', severity: 'warn', title: 'Replies keep the legal text' },
};
/** Gmail's own limit for one signature, counted in characters of HTML. */
export const GMAIL_SIGNATURE_CHARS = 10_000;
/** Rules about marketing messages. A signature has no subject, is not tracked, and carries its own legal text by region. */
export const NOT_FOR_SIGNATURES: ReadonlySet<string> = new Set(['subject-missing', 'preheader-missing', 'gmail-clip', 'spam-trigger', 'unsubscribe-missing', 'tracking-missing', 'disclaimer-missing', 'title-missing', 'lang-missing']);
export const GMAIL_CLIP_BYTES = 102 * 1024;
export const VAGUE = /^(?:click(?: here)?|here|read more|learn more|more|more info|this|link|go|tap here|details|continue|see more|find out more)[\s.!>›»→]*$/i;
export const BULLET = /^\s*(?:[•·▪◦‣●*–—-]|\d{1,2}[.)])\s+\S/;
const PLACEHOLDER = /lorem ipsum|\bTBD\b|\bTODO\b|\[(?:insert|placeholder|name|copy|headline)[^\]]{0,200}\]|\bXX+\b|your (?:headline|copy|text) here/i;
const SPAM = ['act now', 'free money', 'risk-free', 'guaranteed returns', '100% free', 'no obligation', 'winner', 'urgent', 'limited time only', 'cash bonus', 'double your'];

const ordinal = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;

type Raw = Omit<QaIssue, 'severity' | 'category' | 'variants' | 'wcag'>;

function styleOf(el: Dom): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (el.attribs.style ?? '').split(';')) { const i = part.indexOf(':'); if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim(); }
  return out;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
/** What a reader sees. Adjacent blocks must not run together, or phrases at a boundary are missed. */
const readerText = ($: cheerio.CheerioAPI) => squash(cheerio.load(($('body').html() ?? '').replace(/<\/(?:p|h[1-6]|li|td|th|div|tr|caption|summary|figcaption|label)>|<br\s*\/?>/gi, '$& ')).root().text());
/** Keys of the required disclaimers a rendered page does not carry, word for word. The same test the release check uses. */
export const missingDisclaimers = (html: string, brand: Pick<PolicyContext['brand'], 'disclaimers'>): string[] => { const body = readerText(cheerio.load(html)); return brand.disclaimers.filter((d) => d.required && !body.includes(squash(d.text))).map((d) => d.key); };
const REPLY = 'the reply layout';

/** One text version and one Gmail annotation go to everyone, so they are checked against every section that any audience sees. */
function checkShared(docs: Doc[], context: PolicyContext): Raw[] {
  const { channel, settings: { plainTextOverride: text, gmailAnnotation: deal } } = docs[0]!, ctx = { ...context, channel };
  if (channel !== 'email') return [];
  return [
    ...(text?.trim() ? checkTextVersion(text, docs.flatMap((d) => d.modules), ctx) : []).map((d) => ({ rule: QA_RULES[d.rule] ? d.rule : 'guardrail', message: d.message, location: 'the text version' })),
    ...(deal ? checkGmailAnnotation(deal, ctx) : []).map((d) => ({ rule: 'guardrail', message: d.message, location: 'the Gmail deal, in Inbox preview' })),
  ];
}

function checkVariant(v: RenderedVariant, context: PolicyContext): Raw[] {
  const $ = cheerio.load(v.html), out: Raw[] = [], email = v.doc.channel === 'email', signature = v.doc.channel === 'signature', reply = signature && /^reply\b/.test(v.key), ctx = { ...context, channel: v.doc.channel };
  const place = (n: Dom): Pick<Raw, 'moduleId' | 'elementId' | 'location'> => {
    const e = $(n).closest('[data-g-el]').attr('data-g-el'), m = $(n).closest('[data-g-mod]').attr('data-g-mod');
    const moduleId = m ? Number(m) : undefined, elementId = e ? Number(e.split(':')[1]) : undefined;
    const mi = v.doc.modules.findIndex((x) => x.id === moduleId), mod = v.doc.modules[mi];
    if (!mod) return {};
    const el = elementsOf(mod).find((x) => x.id === elementId);
    const nth = el ? elementsOf(mod).filter((x) => x.type === el.type).indexOf(el) + 1 : 0;
    return { moduleId, ...(elementId ? { elementId } : {}), location: el ? `the ${ordinal(nth)} ${el.type} in ${mod.name} (module ${mi + 1})` : `${mod.name} (module ${mi + 1})` };
  };
  const add = (rule: string, message: string, n?: Dom): void => { if (signature && NOT_FOR_SIGNATURES.has(rule)) return; out.push({ rule, message, ...(n ? place(n) : {}) }); };

  // Document
  if (!$('html').attr('lang')?.trim()) add('lang-missing', 'The document has no language.');
  if (!$('head > title').text().trim()) add('title-missing', 'The document has no title.');
  if (email && ctx.library.settings.subject.enabled && !v.doc.settings.subject.trim()) add('subject-missing', 'The subject line is empty.');
  if (email && ctx.library.settings.preheader.enabled && !v.doc.settings.preheader.trim()) add('preheader-missing', 'The preheader is empty.');

  // Contrast: inherited color, size and weight against the nearest painted background.
  const reported = new Set<string>();
  $('body *').contents().each((_, node) => {
    if (node.type !== 'text' || !(node as unknown as { data: string }).data.trim()) return;
    let color: string | undefined, size: string | undefined, weight: string | undefined, bg: string | undefined, hidden = false;
    for (let n = node.parent as Dom | null; n && n.type === 'tag'; n = n.parent as Dom | null) {
      if (['script', 'style', 'title', 'option'].includes(n.name)) return;
      const s = styleOf(n);
      if (s.display === 'none' || s['mso-hide'] === 'all') hidden = true;
      color ??= s.color; size ??= s['font-size'];
      weight ??= s['font-weight'] ?? (/^(b|strong|h[1-3]|th)$/.test(n.name) ? '700' : undefined);
      bg ??= s['background-color'] ?? n.attribs.bgcolor;
    }
    if (hidden) return;
    const fg = color ?? '#000000', back = bg ?? '#ffffff', px = parseFloat(size ?? '16'), bold = weight === 'bold' || Number(weight) >= 700;
    const ratio = contrast(fg, back), need = requiredContrast(px, bold), parent = node.parent as Dom;
    if (ratio !== null && ratio < need) {
      const at = place(parent), k = `${at.moduleId}:${at.elementId}:${fg}:${back}`;
      if (!reported.has(k)) { reported.add(k); add('contrast', `Contrast is ${ratio.toFixed(2)}:1 for ${fg} on ${back}; ${need}:1 is required.`, parent); }
    }
  });

  // Images
  $('img').each((_, n) => {
    const a = n.attribs;
    if (a.alt === undefined || (a.alt.trim() === '' && a['data-g-decorative'] !== '1')) add('alt-missing', 'Image has no alternative text.', n);
    else if (/\.(png|jpe?g|gif|webp|svg)$/i.test(a.alt.trim()) || /^(img|dsc|image)[_-]?\d+/i.test(a.alt.trim())) add('alt-filename', `Alternative text looks like a file name: "${a.alt}".`, n);
    if (!a.width || !a.height) add('image-dimensions', 'Image has no width or height, so the layout will shift.', n);
    const bytes = Number(a['data-g-bytes'] ?? 0);
    if (bytes > 1_000_000) add('image-weight', `Image is ${(bytes / 1e6).toFixed(1)} MB; keep it under 1 MB.`, n);
  });

  // Links
  $('a').each((_, n) => {
    const text = ($(n).text() || $(n).find('img').map((_i, x) => x.attribs.alt ?? '').get().join(' ')).trim(), href = n.attribs.href ?? '';
    if (!text && !n.attribs['aria-label']) add('link-empty', 'Link has no text.', n);
    else if (VAGUE.test(text)) add('link-vague', `"${text}" does not say where it goes. Describe the destination.`, n);
    if (!href || href === '#') return add('link-invalid', `"${text}" has no destination.`, n);
    if (/^(mailto:|tel:|\{\{|%%|\$\{|\{%|<|~)/i.test(href) || n.attribs['data-g-system'] === '1') return;
    let u: URL;
    try { u = new URL(href.replace(/\{\{[^{}]*\}\}|%%[^%]*%%/g, 'token')); } catch { return add('link-invalid', `"${href}" is not a valid URL.`, n); }
    if (u.protocol !== 'https:') add('link-invalid', `"${href}" must use https.`, n);
    if (ctx.library.tracking.enabled && n.attribs['data-g-untracked'] !== '1') {
      const missing = ctx.library.tracking.params.filter((x) => x.required && !u.searchParams.get(x.key)).map((x) => x.key);
      if (missing.length) add('tracking-missing', `"${text}" is missing ${missing.join(', ')}.`, n);
    }
  });

  // Tables, lists, headings, forms
  $('table').each((_, n) => {
    const presentational = /^(presentation|none)$/.test(n.attribs.role ?? ''), own = $(n).find('th').filter((_i, t) => $(t).closest('table')[0] === n);
    if (n.attribs['data-g-table'] === 'data') { if (!own.length || !$(n).children('caption').text().trim()) add('data-table-headers', 'Data table needs header cells and a caption.', n); }
    else if (!presentational) {
      if (!own.length) add('layout-table-role', 'Layout table is missing role="presentation".', n);
      else if (!$(n).children('caption').length) add('data-table-headers', 'Data table needs a caption.', n);
    }
    else if (own.length) add('data-table-headers', 'A table with header cells must not be marked presentational.', n);
  });
  $('p, td, div').each((_, n) => {
    if ($(n).children('p,table,div,ul,ol,h1,h2,h3').length) return;
    const lines = ($(n).html() ?? '').split(/<br\s*\/?>/i).map((l) => cheerio.load(l).text());
    const bullets = lines.filter((l) => BULLET.test(l)).length, sib = $(n).next(n.name).text();
    if (bullets >= 2 || (bullets === 1 && (/^\s*[•·▪◦‣●]/.test(lines.find((l) => BULLET.test(l)) ?? '') || BULLET.test(sib)))) add('fake-list', 'Typed bullets are read as plain text. Use a real list.', n);
  });
  let last = 0;
  $('h1,h2,h3').each((_, n) => { const l = Number(n.name[1]); if (last && l > last + 1) add('heading-order', `Heading level jumps from ${last} to ${l}.`, n); last = l; });
  $('input,select,textarea').each((_, n) => { if (n.attribs.type === 'hidden') return; const id = n.attribs.id; if (!n.attribs['aria-label'] && !(id && $(`label[for="${id}"]`).length) && !$(n).closest('label').length) add('form-label', 'Form field has no label.', n); });
  const ids = new Set<string>();
  $('[id]').each((_, n) => { const id = n.attribs.id!; if (ids.has(id)) add('duplicate-id', `The id "${id}" is used more than once.`, n); ids.add(id); });

  // Brand. The reply layout is not made of library modules, so it is checked as a whole below.
  v.doc.modules.forEach((m, mi) => auditStyle(m, ctx).forEach((d) => out.push({ rule: 'guardrail', message: d.message, moduleId: m.id, location: `${m.name} (module ${mi + 1})` })));
  if (!reply) v.doc.modules.forEach((m, mi) => elementsOf(m).forEach((el) => {
    if (!el.visible) return;
    const at = { moduleId: m.id, elementId: el.id, location: `${el.name ?? el.type} in ${m.name} (module ${mi + 1})` }, text = elementText(el);
    for (const d of auditElement(el, at.location, ctx)) if (d.rule !== 'alt-required') out.push({ rule: 'guardrail', message: d.message, ...at });
    if (PLACEHOLDER.test(text)) out.push({ rule: 'placeholder-text', message: 'Placeholder text is still in place.', ...at });
    if (!el.guardrails.locked) for (const n of evaluateVoice(text, ctx.brand)) out.push({ rule: 'voice', message: n.message, ...at });
  }));
  if (PLACEHOLDER.test(`${v.doc.settings.subject}\n${v.doc.settings.preheader}\n${v.doc.settings.plainTextOverride ?? ''}\n${v.doc.settings.gmailAnnotation?.dealBadge ?? ''}\n${v.doc.settings.gmailAnnotation?.promoCode ?? ''}`)) add('placeholder-text', 'Placeholder text is still in the subject line, preheader, or email settings.');
  for (const n of evaluateVoice(`${v.doc.settings.subject}\n${v.doc.settings.preheader}`, ctx.brand)) add('voice', `Subject or preheader: ${n.message}`);
  const body = readerText($);
  for (const d of ctx.brand.disclaimers) if (d.required && !body.includes(squash(d.text))) add('disclaimer-missing', `The mandatory "${d.key}" disclaimer is missing.`);
  if (!reply) for (const i of moduleLifecycleIssues(v.doc, ctx)) out.push({ rule: i.rule, message: i.message, moduleId: i.moduleId });

  // Deliverability
  if (email) {
    const bytes = Buffer.byteLength(stripAnnotations(v.html));
    if (bytes > GMAIL_CLIP_BYTES) add('gmail-clip', `The HTML is ${(bytes / 1024).toFixed(0)} KB. Gmail clips messages over about 102 KB.`);
    const copy = `${v.doc.settings.subject}\n${v.doc.settings.preheader}\n${body}`.toLowerCase();
    const hits = SPAM.filter((t) => new RegExp(`\\b${t.replace(/[%]/g, '\\%')}(?![a-z])`).test(copy));
    if (hits.length) add('spam-trigger', `Phrases that often trigger spam filters: ${hits.join(', ')}.`);
    if (!$('a[data-g-system="1"][href*="unsubscribe"]').length && !/unsubscribe/i.test($('a').text())) add('unsubscribe-missing', 'There is no unsubscribe link.');
  }
  if (signature) {
    const size = stripAnnotations($('body').html() ?? '').trim().length, copy = JSON.stringify(v.doc.modules), used = [...copy.matchAll(PERSON_TAG)].map((m) => m[1]!);
    const compactMods = v.doc.signatureMeta?.compactModules ?? [];
    const compactUsed = compactMods.length ? [...JSON.stringify(compactMods).matchAll(PERSON_TAG)].map((m) => m[1]!) : [];
    if (size > GMAIL_SIGNATURE_CHARS) add('signature-size', `The signature is ${size.toLocaleString('en-US')} characters of HTML. Gmail accepts ${GMAIL_SIGNATURE_CHARS.toLocaleString('en-US')}.`);
    if (!used.includes('name')) add('signature-person', 'The signature never shows the person\u2019s name.');
    for (const x of new Set([...used, ...compactUsed])) if (!isPersonField(x)) add('signature-person', `Galley does not know a detail called "${x}".`);
    for (const m of compactMods) {
      for (const d of auditReplyPart(m, m.name, ctx)) out.push({ rule: 'guardrail', message: d.message, location: REPLY });
      for (const el of elementsOf(m)) if (el.visible) { const text = elementText(el); if (PLACEHOLDER.test(text)) out.push({ rule: 'placeholder-text', message: 'Placeholder text is still in place.', location: REPLY }); for (const n of evaluateVoice(text, ctx.brand)) out.push({ rule: 'voice', message: n.message, location: REPLY }); }
    }
    if (compactMods.length && !v.doc.signatureMeta?.replyLegal && !reply) {
      const words = (list: Doc['modules']) => list.flatMap(elementsOf).filter((e) => e.visible).map(elementText).join(' ').replace(/\s+/g, ' '), kept = words(compactMods);
      for (const m of v.doc.modules.filter(isLegalPart)) if (!kept.includes(words([m]).trim())) out.push({ rule: 'signature-reply-legal', message: `Replies and forwards leave out \u201c${m.name}\u201d.`, moduleId: m.id, location: REPLY });
    }
    if (v.doc.signatureMeta?.eventBadges?.length) {
      for (const d of checkEventBadges(v.doc.signatureMeta.eventBadges, ctx, 'signatureMeta.eventBadges')) {
        out.push({ rule: 'guardrail', message: d.message, location: d.path });
      }
    }
  } else if (/\{\{\s*person\./.test(JSON.stringify(v.doc.modules))) add('link-invalid', 'Details about a person work in signatures only.');
  // Numbers in the reply layout are its own, so they must not point at a part of the full signature.
  return reply ? out.map(({ moduleId: _m, elementId: _e, ...x }) => ({ ...x, location: REPLY })) : out;
}

export const stripAnnotations = (html: string) => html.replace(/ data-g-[a-z]+="[^"]*"/g, '');

/** Checks every audience version and merges identical issues, listing which versions each one affects. */
export function runQa(variants: RenderedVariant[], ctx: PolicyContext): QaReport {
  const merged = new Map<string, QaIssue>(), config: LibraryConfig['qa'] = ctx.library.qa;
  const shared = variants.length ? checkShared(variants.map((v) => v.doc), ctx) : [];
  for (const v of variants)
    for (const raw of [...checkVariant(v, ctx), ...shared]) {
      const rule = QA_RULES[raw.rule]!, set = config[raw.rule];
      if (set === 'off') continue;
      // Mandatory module updates and removed modules always block.
      const forced = raw.rule === 'module-outdated' && raw.message.includes('mandatory') ? 'block' : undefined;
      const k = `${raw.rule}|${raw.moduleId}|${raw.elementId}|${raw.message}`, have = merged.get(k);
      if (have) { if (!have.variants.includes(v.label)) have.variants.push(v.label); }
      else merged.set(k, { ...raw, category: rule.category, severity: forced ?? set ?? rule.severity, ...(rule.wcag ? { wcag: rule.wcag } : {}), variants: [v.label] });
    }
  const issues = [...merged.values()].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'block' ? -1 : 1));
  return { passed: !issues.some((i) => i.severity === 'block'), issues, variantsChecked: variants.map((v) => v.label), bytes: Object.fromEntries(variants.map((v) => [v.label, Buffer.byteLength(stripAnnotations(v.html))])), checkedAt: new Date().toISOString() };
}
export type { AnyNode };
