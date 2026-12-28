import Handlebars from 'handlebars'; import { describe, expect, it } from 'vitest';
import type { DynamicModule, Predicate } from '@galley/ast';
import { library, brand, makeDoc } from '../../governance/test/fixtures.js';
import { compileFor, dialect, renderText } from '../src/index.js';
const opt = { brand, library, resolveAsset: (s: string) => s }, dyn = {} as DynamicModule;
/** Mailgun's engine renders nothing when `equal` does not match, even with an {{else}}. */
const hb = Handlebars.create(); hb.registerHelper('equal', function (this: unknown, a: unknown, b: unknown, o: Handlebars.HelperOptions) { return String(a) === String(b) ? o.fn(this) : ''; });
const p = (attribute: string, op: Predicate['op'], value?: Predicate['value']): Predicate => ({ attribute, op, ...(value === undefined ? {} : { value }) }) as Predicate;
type Seg = [name: string, match: 'all' | 'any', predicates: Predicate[]];
const build = (segs: Seg[], rest: string, map = {}) => dialect('mailgun', map).conditional(dyn, [...segs.map(([name, match, predicates]) => ({ segment: { id: name, name, condition: { match, predicates } }, html: `[${name}]` })), { segment: { id: 'rest', name: 'Everyone else', condition: null }, html: rest }]).html;
const see = (tpl: string, recipient: object) => hb.compile(tpl)({ recipient });
/** What Galley means by a condition: first match wins. */
const meant = (segs: Seg[], rest: string, who: Record<string, unknown>) => { const hit = segs.find(([, m, ps]) => ps[m === 'all' ? 'every' : 'some']((x) => (x.op === 'exists' ? !!who[x.attribute] : String(who[x.attribute]) === String(x.value)))); return hit ? `[${hit[0]}]` : rest; };

describe('Mailgun templates', () => {
  const cases: [string, Seg[], string][] = [
    ['has a value, else', [['Advised', 'all', [p('advisor', 'exists')]]], 'rest'], ['all of several', [['Both', 'all', [p('advisor', 'exists'), p('city', 'exists')]]], 'rest'], ['any of several', [['Either', 'any', [p('advisor', 'exists'), p('city', 'exists')]]], 'rest'],
    ['two in order', [['Advised', 'all', [p('advisor', 'exists')]], ['Local', 'all', [p('city', 'exists')]]], 'rest'], ['equal, others see nothing', [['Gold', 'all', [p('tier', 'eq', 'gold')]], ['Silver', 'any', [p('tier', 'eq', 'silver'), p('tier', 'eq', 'bronze')]]], ''],
    ['has a value and equal', [['Gold and advised', 'all', [p('advisor', 'exists'), p('tier', 'eq', 'gold')]]], ''], ['number', [['Five', 'all', [p('tier', 'eq', 5)]]], ''],
  ];
  it.each(cases)('%s: every person sees what Galley shows', (_n, segs, rest) => { const tpl = build(segs, rest); for (const advisor of ['Sam', '', undefined]) for (const city of ['Boston', undefined]) for (const tier of ['gold', 'silver', 'bronze', 'other', 5, undefined]) { const who = { advisor, city, tier }; expect(see(tpl, who), JSON.stringify(who)).toBe(meant(segs, rest, who)); } });
  it.each<[string, Seg[], string, RegExp]>([
    ['at least', [['Rich', 'all', [p('assets', 'gte', 5)]]], '', /“Rich”.*no test for “at least”/], ['is not', [['Rest', 'all', [p('tier', 'neq', 'x')]]], '', /“is not”/], ['contains', [['Has', 'all', [p('tier', 'contains', 'x')]]], '', /“contains”/],
    ['equal with other content', [['Gold', 'all', [p('tier', 'eq', 'gold')]]], 'rest', /cannot show something else/], ['two that can both match', [['Gold', 'all', [p('tier', 'eq', 'gold')]], ['US', 'all', [p('region', 'eq', 'us')]]], '', /cannot show something else/], ['the same value twice', [['A', 'all', [p('tier', 'eq', 'x')]], ['B', 'all', [p('tier', 'eq', 'x')]]], '', /cannot show/], ['a quote in a value', [['Q', 'all', [p('tier', 'eq', 'a"b')]]], '', /quote/],
  ])('refuses %s and says why', (_n, segs, rest, why) => expect(() => build(segs, rest)).toThrow(why));
  it('merges use the value or the fallback, escaped', () => {
    const t = renderText('Hi {{first_name|R&D "team"}} <b>', dialect('mailgun')); expect(see(t, { first_name: '<i>Ana' })).toBe('Hi &lt;i&gt;Ana &lt;b&gt;'); expect(see(t, {})).toBe('Hi R&amp;D &quot;team&quot; &lt;b&gt;');
    expect(renderText('{{first_name|x}}', dialect('mailgun', { '*': '', first_name: 'fname' }))).toBe('{{#if fname}}{{fname}}{{else}}x{{/if}}');
  });
  it('copy that looks like Mailgun code stays copy', () => { for (const s of ['{{#each x}}', '%recipient.email%', '%unsubscribe_url%', '%tag_unsubscribe_url%']) expect(renderText(s, dialect('mailgun'))).not.toMatch(/\{\{|%(recipient|\w*unsub)/); expect(renderText('50% off, 20% back')).toBe('50% off, 20% back'); });
  it('refuses a personalized subject and a view-in-browser link, and links to unsubscribe', () => { const d = makeDoc(); d.settings.subject = 'Hi {{first_name|you}}'; expect(() => compileFor(d, 'mailgun', opt)).toThrow(/personalize the subject/); expect(() => dialect('mailgun').system('view_in_browser')).toThrow(/no view-in-browser/); expect(dialect('mailgun').system('unsubscribe')).toBe('%unsubscribe_url%'); });
});
