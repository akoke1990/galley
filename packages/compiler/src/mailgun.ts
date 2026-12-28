import type { Condition, Predicate, Segment } from '@galley/ast';
import { CompileError, type Dialect, type FieldMap } from './dialects.js';
import { esc } from './text.js';

type Branch = { segment: Segment; html: string };
const NAME = /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/;
const OPS: Partial<Record<Predicate['op'], string>> = { neq: '“is not”', gt: '“more than”', gte: '“at least”', lt: '“less than”', lte: '“at most”', contains: '“contains”' };
/**
 * Mailgun templates use a small set of Handlebars helpers: if, unless, each, with and equal. There is no comparison of size, no "contains"
 * and no "and/or". `equal` has no working {{else}}: Mailgun's own engine leaves it out, so a mismatch shows nothing.
 * Audiences that need more than that are refused, never simplified. Per-recipient values live under `recipient.` when a message is sent.
 * `map['*']` replaces that prefix for senders who pass values once for the whole message.
 */
export function mailgun(map: FieldMap = {}): Dialect {
  const prefix = map['*'] ?? 'recipient.';
  const f = (a: string) => { const n = `${prefix}${map[a] ?? a}`; if (!NAME.test(n)) throw new CompileError(`Mailgun cannot use “${n}” as a variable name.`); return n; };
  const refuse = (s: Segment, why: string): never => { throw new CompileError(`Mailgun cannot express the audience “${s.name}”: ${why} Change the audience, or use another platform for this email.`); };
  const quoted = (s: Segment, v: unknown) => { const x = String(v); return /["\\{}\r\n]/.test(x) ? refuse(s, 'its value has a quote, backslash, brace or line break.') : `"${x}"`; };
  const equal = (s: Segment, p: Predicate, html: string) => `{{#equal ${f(p.attribute)} ${quoted(s, p.value)}}}${html}{{/equal}}`;

  /** One test. `rest` is what everyone else sees, and has to be empty for `equal`. */
  const test = (s: Segment, p: Predicate, html: string, rest: string): string => {
    if (p.op === 'exists') return `{{#if ${f(p.attribute)}}}${html}{{else}}${rest}{{/if}}`;
    if (p.op !== 'eq') return refuse(s, `its templates have no test for ${OPS[p.op]}.`);
    return rest === '' ? equal(s, p, html) : refuse(s, 'its “equal” test cannot show something else to people who do not match.');
  };
  const either = (s: Segment, c: Condition, html: string, rest: string) => c.match === 'all' ? c.predicates.reduceRight((h, p) => test(s, p, h, rest), html) : c.predicates.reduceRight((r, p) => test(s, p, html, r), rest);
  /** Tests on one attribute with different values can never both match, so they can stand side by side. */
  const separate = (bs: Branch[]): string | null => {
    const ps = bs.flatMap((b) => b.segment.condition!.predicates), values = ps.map((p) => String(p.value));
    if (!ps.every((p) => p.op === 'eq' && p.attribute === ps[0]!.attribute) || new Set(values).size !== values.length || bs.some((b) => b.segment.condition!.match === 'all' && b.segment.condition!.predicates.length > 1)) return null;
    return bs.map((b) => b.segment.condition!.predicates.map((p) => equal(b.segment, p, b.html)).join('')).join('');
  };
  return {
    id: 'mailgun',
    tag: (n, fb) => { const x = f(n), other = esc(fb).replace(/[{}]/g, '').replace(/%/g, '&#37;'); return `{{#if ${x}}}{{${x}}}{{else}}${other}{{/if}}`; },
    system: (n) => { if (n === 'unsubscribe') return '%unsubscribe_url%'; throw new CompileError('Mailgun has no view-in-browser link. Use a header without that link.'); },
    conditional: (_d, all) => {
      const last = all.at(-1)!, bs = all.slice(0, -1), side = last.html === '' ? separate(bs) : null;
      const html = side ?? bs.reduceRight((rest, b) => either(b.segment, b.segment.condition!, b.html, rest), last.html);
      // Each extra test copies what follows it. This stops a long list from growing without limit.
      if (html.length > 400_000) throw new CompileError('This section has too many audience versions for a Mailgun template.');
      return { html };
    },
  };
}
