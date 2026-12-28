import { elementText, elementsOf, enumerateVariants, resolveVariant, richText, type Doc, type Element, type Variant } from '@galley/ast';
import { CompileError, dialect as make, type Companion, type Dialect, type DialectId, type FieldMap } from './dialects.js';
import { renderEmail, type RenderOptions } from './email.js';
import { WEB, renderLanding } from './landing.js';
import { renderSignature, signaturePage, signatureSamples } from './signature.js';
import { TAG, esc, plainPreview, renderText } from './text.js';
import { trackedUrl } from './tracking.js';

export interface CompiledVariant { key: string; label: string; rules: string[]; html: string; doc: Doc }
type Base = Omit<RenderOptions, 'dialect'>;

export function renderVariant(doc: Doc, v: Variant, opt: Base): CompiledVariant {
  if (doc.channel === 'signature') { const s = signatureSamples(doc).find((x) => x.key === v.key)!; return { key: s.key, label: s.label, rules: s.rules, doc: s.doc, html: signaturePage(doc, renderSignature(s.doc, s.person, '', opt)) }; }
  const resolved = resolveVariant(doc, v);
  return { key: v.key, label: v.label, rules: v.rules, doc: resolved, html: (doc.channel === 'email' ? renderEmail(resolved, opt) : renderLanding(resolved, opt)).html };
}
/** The versions of a document, before drawing them: audiences for an email, sample people for a signature. */
export const variantsOf = (doc: Doc): Variant[] => (doc.channel === 'signature' ? signatureSamples(doc).map((s) => ({ key: s.key, label: s.label, rules: s.rules, selection: {} })) : enumerateVariants(doc));
/** Every audience version. QA, proofs and approvals all run on this list. */
export const compileVariants = (doc: Doc, opt: Base): CompiledVariant[] => variantsOf(doc).map((v) => renderVariant(doc, v, opt));
/** Leaves Galley's own tags in place, so whoever imports the file sees what still has to be filled in. */
const AS_WRITTEN: Dialect = { id: 'web', tag: (n, f) => esc(`{{${n}${f ? `|${f}` : ''}}}`), system: (n) => `{{system.${n}}}`, conditional: () => { throw new CompileError('An exported file holds one audience.'); } };
/** Files to download. Previews show sample people; a file that leaves Galley must never greet a customer with a sample name. A web page has no recipient, so it uses the fallbacks. */
export const exportVariants = (doc: Doc, opt: Base): CompiledVariant[] => enumerateVariants(doc).map((v) => { const r = resolveVariant(doc, v), o = { ...opt, annotate: false }; return { key: v.key, label: v.label, rules: v.rules, doc: r, html: (doc.channel === 'email' ? renderEmail(r, { ...o, dialect: AS_WRITTEN }) : renderLanding(r, { ...o, dialect: WEB })).html }; });

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
export interface Package { target: DialectId; html: string; subject: string; preheader: string; text: string; companions: Companion[] }
/** One send-ready package for a platform, with all audience logic in that platform's own syntax. */
export function compileFor(doc: Doc, target: DialectId, opt: Base, fields: FieldMap = {}): Package {
  if (doc.channel === 'signature') throw new CompileError('Signatures are rolled out to people, not sent from an email platform.');
  if (doc.channel !== 'email') throw new CompileError('Landing pages are exported as HTML, not deployed to an email platform.');
  const d = make(target, fields), { html, companions } = renderEmail(doc, { ...opt, annotate: false, dialect: d });
  if (target === 'eloqua') {
    // The fallback lives on Eloqua's merge asset, so each merge is a dependency to check.
    const seen = new Set<string>();
    for (const m of JSON.stringify(doc, (k, v: unknown) => (k === 'html' ? undefined : v)).matchAll(TAG)) {
      const system = m[1]!.startsWith('system.'), bare = system ? m[1]!.slice(7) : m[1]!, name = fields[bare] ?? (system ? `galley_${bare}_url` : `galley_${bare}`);
      if (!seen.has(name)) { seen.add(name); companions.push({ kind: 'field_merge', name, field: bare, fallback: m[2] ?? '' }); }
    }
  }
  // Mailgun shares one subject between everyone in a batch, and does not document variables in it.
  if (target === 'mailgun' && doc.settings.subject.match(TAG)) throw new CompileError('Mailgun templates cannot personalize the subject line. Use a subject that suits everyone.');
  const plain = (s: string) => unescape(renderText(s, d));
  return { target, html, subject: plain(doc.settings.subject), preheader: plain(doc.settings.preheader), text: plainText(resolveVariant(doc, { selection: {} }), opt), companions };
}

/** Plain-text part. Uses the fallback audience and generic greetings, since it can't branch. */
export function plainText(doc: Doc, opt: Pick<Base, 'library'>): string {
  const url = (u: string, t?: Record<string, string>, off?: boolean) => trackedUrl(u, doc.tracking, t, opt.library.tracking, off);
  const line = (e: Element): string => {
    if (!e.visible) return '';
    if (e.type === 'button') return `${e.label}: ${url(e.url, e.tracking, e.trackingDisabled)}`;
    if (e.type === 'image') return e.decorative ? '' : `[${e.alt}]`;
    if (e.type === 'text') { const links = e.content.flatMap((b) => (b.type === 'list' ? b.items.flat() : b.runs)).filter((r) => r.link && !r.link.url.startsWith('{{system.')); return [richText(e.content), ...links.map((r) => `${r.text}: ${url(r.link!.url, r.link!.tracking)}`)].join('\n'); }
    return elementText(e);
  };
  return doc.modules.map((m) => elementsOf(m).map(line).filter(Boolean).join('\n\n')).filter(Boolean).join('\n\n---\n\n').replace(TAG, (_m, _n, f?: string) => f ?? '');
}
export { plainPreview };
