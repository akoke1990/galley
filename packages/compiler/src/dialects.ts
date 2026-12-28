import type { Condition, Doc, DynamicModule, Predicate, Segment } from '@galley/ast';
import { mailgun } from './mailgun.js';
import { esc } from './text.js';

/** The content can't be expressed on the chosen platform. The message is safe to show. */
export class CompileError extends Error { override name = 'CompileError'; }

export const DIALECTS = ['sfmc', 'marketo', 'braze', 'ajo', 'eloqua', 'mailgun'] as const;
export type DialectId = (typeof DIALECTS)[number];
/**
 * Something the platform must hold alongside the HTML because it can't run conditions inline.
 * Vendor docs show no public create endpoint for these, so deployment looks them up and fails clearly when missing.
 */
export type Companion =
  | { kind: 'script_token'; name: string; body: string; fields: string[] }
  | { kind: 'dynamic_content'; name: string; placeholder: string; rules: { name: string; condition: Condition; html: string }[]; defaultHtml: string }
  | { kind: 'field_merge'; name: string; field: string; fallback: string };

export interface Dialect {
  id: DialectId | 'web';
  tag(name: string, fallback: string, attr: boolean): string;
  system(name: 'unsubscribe' | 'view_in_browser'): string;
  conditional(dyn: DynamicModule, branches: { segment: Segment; html: string }[]): { html: string; companion?: Companion };
  /** Dialect for markup inside a conditional branch, when it differs. */
  inner?: Dialect;
  prelude?: (doc: Doc) => string;
}
/** Maps Galley attribute names to platform field names. */
export type FieldMap = Record<string, string>;

const pascal = (s: string) => s.split(/[_.]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
const title = (s: string) => s.split(/[_.]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const num = (v: unknown) => typeof v === 'number';
/** Quotes a literal and removes anything that could end the string or open script. */
const str = (v: unknown, q: '"' | "'") => q + String(v).replace(/[\\"'\r\n]/g, '').replace(/[{}%$#]/g, '') + q;
const lit = (p: Predicate, q: '"' | "'") => (typeof p.value === 'string' ? str(p.value, q) : String(p.value));
const join = (c: Condition, all: string, any: string, f: (p: Predicate) => string) => c.predicates.map(f).join(c.match === 'all' ? ` ${all} ` : ` ${any} `);
const SYMBOL = { eq: '==', neq: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
type Compare = keyof typeof SYMBOL;

function chain(branches: { segment: Segment; html: string }[], t: { if: (c: string) => string; elseif: (c: string) => string; else: string; end: string }, cond: (c: Condition) => string): string {
  return branches.map((b, i) => (b.segment.condition ? (i === 0 ? t.if : t.elseif)(cond(b.segment.condition)) : t.else) + b.html).join('') + t.end;
}

export function sfmc(map: FieldMap = {}): Dialect {
  const f = (a: string) => `AttributeValue("${map[a] ?? pascal(a)}")`;
  const pred = (p: Predicate) => (p.op === 'exists' ? `NOT Empty(${f(p.attribute)})` : p.op === 'contains' ? `IndexOf(${f(p.attribute)}, ${str(p.value, '"')}) > 0` : `${f(p.attribute)} ${SYMBOL[p.op as Compare]} ${lit(p, '"')}`);
  return {
    id: 'sfmc',
    tag: (n, fb) => `%%=IIF(Empty(${f(n)}), ${str(fb, '"')}, ${f(n)})=%%`,
    system: (n) => (n === 'unsubscribe' ? '%%unsub_center_url%%' : '%%view_email_url%%'),
    conditional: (_d, b) => ({ html: chain(b, { if: (c) => `%%[ IF ${c} THEN ]%%`, elseif: (c) => `%%[ ELSEIF ${c} THEN ]%%`, else: '%%[ ELSE ]%%', end: '%%[ ENDIF ]%%' }, (c) => join(c, 'AND', 'OR', pred)) }),
  };
}

export function braze(map: FieldMap = {}): Dialect {
  const std = new Set(['first_name', 'last_name', 'city', 'country', 'language']);
  const f = (a: string) => (std.has(a) && !map[a] ? `\${${a}}` : `custom_attribute.\${${map[a] ?? a}}`);
  const v = (a: string) => `{{${f(a)}}}`;
  const pred = (p: Predicate) => (p.op === 'exists' ? `${v(p.attribute)} != blank` : p.op === 'contains' ? `${v(p.attribute)} contains ${str(p.value, "'")}` : `${v(p.attribute)} ${SYMBOL[p.op as Compare]} ${lit(p, "'")}`);
  return {
    id: 'braze',
    tag: (n, fb) => `{{${f(n)} | default: ${str(fb, "'")}}}`,
    system: (n) => { if (n === 'unsubscribe') return '{{${set_user_to_unsubscribed_url}}}'; throw new CompileError('Braze has no view-in-browser link. Use a header without that link.'); },
    conditional: (_d, b) => ({ html: chain(b, { if: (c) => `{% if ${c} %}`, elseif: (c) => `{% elsif ${c} %}`, else: '{% else %}', end: '{% endif %}' }, (c) => join(c, 'and', 'or', pred)) }),
  };
}

export function ajo(map: FieldMap = {}): Dialect {
  const known: FieldMap = { first_name: 'person.name.firstName', last_name: 'person.name.lastName', city: 'homeAddress.city' };
  const f = (a: string) => `profile.${map[a] ?? known[a] ?? a}`;
  const pred = (p: Predicate) => (p.op === 'exists' ? `isNotEmpty(${f(p.attribute)})` : p.op === 'contains' ? `contains(${f(p.attribute)}, ${str(p.value, '"')})` : `${f(p.attribute)} ${p.op === 'eq' ? '=' : SYMBOL[p.op as Compare]} ${lit(p, '"')}`);
  return {
    id: 'ajo',
    tag: (n, fb) => `{%= ${f(n)} ?: ${str(fb, '"')} %}`,
    system: (n) => (n === 'unsubscribe' ? '{{unsubscribeLink}}' : '{{mirrorPageLink}}'),
    conditional: (_d, b) => ({ html: chain(b, { if: (c) => `{%#if ${c}%}`, elseif: (c) => `{%else if ${c}%}`, else: '{%else%}', end: '{%/if%}' }, (c) => join(c, 'and', 'or', pred)) }),
  };
}

export function marketo(map: FieldMap = {}): Dialect {
  const f = (a: string) => `$lead.${map[a] ?? pascal(a)}`;
  // Lead fields reach Velocity as strings, so numbers are converted first.
  const pred = (p: Predicate) => (p.op === 'exists' ? `(${f(p.attribute)} && ${f(p.attribute)} != "")` : p.op === 'contains' ? `${f(p.attribute)}.contains(${str(p.value, '"')})` : `${num(p.value) ? `$convert.toNumber(${f(p.attribute)})` : f(p.attribute)} ${SYMBOL[p.op as Compare]} ${typeof p.value === 'number' ? p.value : str(p.value, '"')}`);
  const system = (n: 'unsubscribe' | 'view_in_browser') => (n === 'unsubscribe' ? '{{system.unsubscribeLink}}' : '{{system.viewAsWebpageLink}}');
  const self: Dialect = {
    id: 'marketo', system,
    tag: (n, fb) => `{{lead.${title(n)}:default=${fb.replace(/[{}<>"]/g, '')}}}`,
    conditional: (d, b) => {
      const name = `galley_${d.id}`, fields = [...new Set(b.flatMap((x) => x.segment.condition?.predicates.map((p) => map[p.attribute] ?? pascal(p.attribute)) ?? []))];
      return { html: `{{my.${name}}}`, companion: { kind: 'script_token', name, fields, body: chain(b, { if: (c) => `#if(${c})`, elseif: (c) => `#elseif(${c})`, else: '#{else}', end: '#end' }, (c) => join(c, '&&', '||', pred)) } };
    },
  };
  // {{lead.*}} tokens don't resolve inside script output, so branches use Velocity for merges.
  self.inner = { ...self, tag: (n, fb) => { const x = f(n).slice(1); return `#if($!{${x}} != "")$!{${x}}#{else}${esc(fb)}#end`; } };
  return self;
}

export function eloqua(map: FieldMap = {}): Dialect {
  const f = (a: string) => map[a] ?? `galley_${a}`;
  return {
    id: 'eloqua',
    tag: (n, _fb, attr) => (attr ? `~~eloqua..type--emailfield..syntax--${f(n)}~~` : `<span class="eloquaemail">${f(n)}</span>`),
    system: (n) => `~~eloqua..type--emailfield..syntax--${map[n] ?? `galley_${n}_url`}~~`,
    conditional: (d, b) => {
      const placeholder = `GALLEY_DC_${d.id}`;
      return { html: `<span elqid="${placeholder}" elqtype="DynamicContent" class="remove-absolute" style="display:block"></span>`, companion: { kind: 'dynamic_content', name: `galley_${d.id}`, placeholder, rules: b.filter((x) => x.segment.condition).map((x) => ({ name: x.segment.name, condition: x.segment.condition!, html: x.html })), defaultHtml: b.at(-1)!.html } };
    },
  };
}
export const dialect = (id: DialectId, map: FieldMap = {}): Dialect => ({ sfmc, marketo, braze, ajo, eloqua, mailgun })[id](map);
