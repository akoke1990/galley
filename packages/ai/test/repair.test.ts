import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { elementText, findElement, p, type Doc } from '@galley/ast';
import { applyOps } from '@galley/governance';
import { ctx, makeDoc, set } from '../../governance/test/fixtures.js';
import { figureFlags, localizeDoc, proposeAbVariants, proposeEdits, tryWith, writeAudiences, writeCopy, type LlmConfig, type TryOp } from '../src/index.js';

const servers: Server[] = []; afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });
type Ask = Record<string, any>;
/** A local endpoint that answers from a script. Null means the provider fails. The last answer repeats. */
async function model(...answers: (object | null)[]): Promise<{ cfg: LlmConfig; seen: Ask[] }> {
  const seen: Ask[] = [], server = createServer((q, r) => { let body = ''; q.on('data', (c) => (body += c)); q.on('end', () => {
    const user = (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content; seen.push(JSON.parse(/<(request|slots)>\n([\s\S]+)\n<\/\1>/.exec(user)![2]!) as Ask);
    const a = answers[Math.min(seen.length, answers.length) - 1]!;
    r.writeHead(a ? 200 : 429, { 'content-type': 'application/json', 'x-should-retry': 'false' }).end(JSON.stringify(a ? { choices: [{ message: { role: 'assistant', content: JSON.stringify(a) } }] } : { error: { message: 'SECRET', type: 'rate_limit_error' } }));
  }); });
  servers.push(server); await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { cfg: { provider: 'compatible', model: 'local', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }, seen };
}
const edits = (copy: Record<string, string>) => ({ edits: Object.entries(copy).map(([ref, value]) => ({ action: 'rewrite', ref, property: '', value, reason: 'r' })), cannot: [] });
const draft = (copy: Record<string, string>, subject = 'Spring', preheader = 'Spring') => ({ subject, preheader, copy: Object.entries(copy).map(([ref, text]) => ({ ref, text })) });
/** An email whose footer nobody locked, with the way out of the list in it. */
const openFooter = (): Doc => { const d = makeDoc(), el = findElement(d.modules[1]!, 1)!; if (el.type === 'text') Object.assign(el, { guardrails: {}, content: [p('Investing involves risk.'), { type: 'paragraph', runs: [{ text: 'Unsubscribe', link: { url: '{{system.unsubscribe}}' } }] }] }); return d; };
const headline = (d: Doc) => elementText(findElement(d.modules[0]!, 1)!);
const long = 'x'.repeat(60);

describe('keeping the better of two tries', () => {
  const propose = (cfg: LlmConfig) => proposeEdits(cfg, makeDoc(), ctx, { instruction: 'Make it stronger' });
  it.each([
    ['breaks a rule', edits({ '1.1': long }), 3],
    ['leaves the item out', edits({}), 2],
    ['never comes, because the provider fails', null, 2],
  ])('uses the first when the second %s', async (_what, second, requests) => {
    const { cfg, seen } = await model(edits({ '1.1': 'Save 20% on planning' }), second), r = await propose(cfg);
    expect(seen).toHaveLength(requests);
    expect(seen[1]!.copy).toMatchObject([{ ref: '1.1', problem: '"20%" is not in the original copy or the brief. Remove it.' }]);
    expect(r.changes).toMatchObject([{ after: 'Save 20% on planning', flags: [{ type: 'added', text: '20%' }] }]);
    expect(headline(r.doc)).toBe('Save 20% on planning');
    expect(r.refused).toEqual([]);
    expect(r.cannot).toEqual(second ? [] : ['Some suggestions could not be repaired. The provider is rate limiting requests. Try again shortly.']);
  });
  it('uses the second when it is as good or better', async () => {
    const { cfg } = await model(edits({ '1.1': 'Save 20% on planning' }), edits({ '1.1': 'Plan with an advisor' }));
    expect((await propose(cfg)).changes).toMatchObject([{ after: 'Plan with an advisor', flags: [] }]);
  });
  it('goes back to the first when the second fixes the tone by inventing a figure, and says what is off', async () => {
    const { cfg } = await model(edits({ '1.1': 'Plan ahead now! Today!' }), edits({ '1.1': 'Plan ahead and save 50%' }));
    expect((await propose(cfg)).changes).toMatchObject([{ after: 'Plan ahead now! Today!', flags: [], notes: ['2 exclamation marks; the brand voice allows 1.'] }]);
  });
  it('does not lose the unsubscribe link to a request for shorter copy', async () => {
    const start = openFooter(), short = 'Investing involves risk.', ask = async (...answers: object[]) => { const m = await model(...answers); return { ...m, r: await proposeEdits(m.cfg, start, ctx, { instruction: 'Make it shorter', aim: { moduleId: 2 } }) }; };
    const fixed = await ask(edits({ '2.1': short }), edits({ '2.1': `${short} [Unsubscribe]({{system.unsubscribe}})` }));
    expect(JSON.stringify(fixed.seen[1])).toContain('Keep the link to {{system.unsubscribe}}.'); expect(JSON.stringify(fixed.r.doc.modules[1])).toContain('{{system.unsubscribe}}');
    const never = await ask(edits({ '2.1': short })); expect(never.r.doc).toEqual(start); expect(never.r.refused.map((x) => x.rule)).toEqual(['link-removed']);
  });
  it('never brings back copy that broke a rule', async () => {
    const { cfg } = await model(edits({ '1.1': `Save 20% ${long}` }), edits({}));
    const r = await propose(cfg); expect(r.changes).toEqual([]); expect(r.refused.map((x) => x.rule)).toEqual(['max-chars', 'new-fact']);
  });
  it('keeps an audience version that lost a condition, marked, when the repair is worse', async () => {
    const start = applyOps(makeDoc(), [{ op: 'update_element', moduleId: 1, elementId: 1, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Plan by December 31' }] }] } }], ctx).doc;
    const tryOp: TryOp = async (doc, op) => (op.op === 'apply_segment_set' ? applyOps(doc, [{ op: 'apply_segment_set', moduleId: op.moduleId, set, segments: [] }], ctx) : tryWith(ctx)(doc, op));
    const { cfg, seen } = await model(edits({ '1.1@hnw': 'Your private plan', '1.1@std': 'Plan by December 31', '1.2@hnw': 'Book a review', '1.2@std': 'Book a review' }), edits({ '1.1@hnw': long }));
    const r = await writeAudiences(cfg, start, ctx, { set: { ...set, id: 'wealth' }, moduleIds: [1], tryOp });
    expect(seen[1]!.copy).toMatchObject([{ ref: '1.1@hnw', problem: 'Keep "December 31".' }]);
    expect(r.changes.map((c) => c.after)).toEqual(['Varies by Wealth', 'Your private plan']);
    expect(r.changes[1]).toMatchObject({ requires: ['c1'], flags: [{ type: 'dropped', text: 'December 31' }] }); expect(r.refused).toEqual([]);
  });
});

describe('drafts', () => {
  const brief = 'Our advisors review your plan with you each spring. Meetings take 45 minutes.';
  const write = (cfg: LlmConfig, lang = 'en-US') => writeCopy(cfg, makeDoc(), ctx, { kind: 'brief', brief, lang });
  it('send an invented figure or link back with the reason, and use the repair', async () => {
    const { cfg, seen } = await model(draft({ '1.1': '# Save 20% this spring', '1.2': 'Book a review' }), draft({ '1.1': '# Meet for 45 minutes' }));
    const r = await write(cfg);
    expect(seen).toHaveLength(2); expect(seen[1]!.slots).toMatchObject([{ ref: '1.1', current: '# Save 20% this spring', problem: '"20%" is not in the brief or the template.' }]);
    expect(headline(r.doc)).toBe('Meet for 45 minutes'); expect([r.unresolved, r.flagged, r.stopped]).toEqual([[], [], undefined]);
    // The screen finds the place by this path, and shows what was struck out.
    expect(r.rounds[0]!.declined).toEqual([{ code: 'GUARDRAIL_VIOLATION', rule: 'new-fact', path: 'modules.1.elements.1', message: '"20%" is not in the brief or the template.', attempted: '20%' }]);
    const link = await model(draft({ '1.1': '# [Plan](https://www.acme.example/elsewhere)', '1.2': 'Book a review' })), l = await write(link.cfg);
    expect(headline(l.doc)).toBe('Plan ahead'); expect(l.unresolved.map((x) => x.rule)).toEqual(['link-not-offered']);
  });
  it('leave the footer alone even when nobody locked it, while a translation still reads it', async () => {
    const start = openFooter(), { cfg, seen } = await model(draft({ '1.1': '# Meet for 45 minutes', '1.2': 'Book a review', '2.1': 'Nothing to see here.' }));
    const r = await writeCopy(cfg, start, ctx, { kind: 'brief', brief, lang: 'en-US' });
    expect(seen[0]!.slots.map((s: Ask) => s.ref)).toEqual(['1.1', '1.2']); expect(headline(r.doc)).toBe('Meet for 45 minutes'); expect(r.doc.modules[1]).toEqual(start.modules[1]);
    const de = await model(draft({})); await writeCopy(de.cfg, start, ctx, { kind: 'translate', lang: 'de-DE' }); expect(de.seen[0]!.slots.map((s: Ask) => s.ref)).toContain('2.1');
  });
  it('never save an unsupported claim, and say which place kept its copy', async () => {
    const { cfg, seen } = await model(draft({ '1.1': '# Save 20% this spring', '1.2': 'Book a review' }, 'Only $99 this spring'));
    const r = await write(cfg);
    expect(seen).toHaveLength(3); expect(JSON.stringify(r.doc)).not.toMatch(/20%|\$99/); expect(headline(r.doc)).toBe('Plan ahead');
    expect(r.unresolved.map((x) => [x.path, x.message])).toEqual([['settings.subject', '"$99" is not in the brief or the template.'], ['modules.1.elements.1', '"20%" is not in the brief or the template.']]);
    expect(applyOps(makeDoc(), r.ops, ctx)).toMatchObject({ doc: r.doc, declined: [] });
  });
  it('ask once in another language, then leave the figure to a person', async () => {
    const { cfg, seen } = await model(draft({ '1.1': '# Ab 99 € im Frühjahr', '1.2': 'Termin vereinbaren' }));
    const r = await write(cfg, 'de-DE');
    expect(seen).toHaveLength(2); expect(headline(r.doc)).toBe('Ab 99 € im Frühjahr'); expect(r.unresolved).toEqual([]);
    expect(r.flagged).toMatchObject([{ rule: 'new-fact', path: 'modules.1.elements.1', attempted: '99' }]);
  });
  it('report a place the repair skipped, and one that was never written', async () => {
    const { cfg, seen } = await model(draft({ '1.1': `# ${long}` }), draft({}));
    const r = await write(cfg);
    expect(seen).toHaveLength(2); expect(seen[1]!.slots.map((s: Ask) => [s.ref, s.problem])).toEqual([['1.1', expect.stringContaining('the limit is 40')], ['1.2', 'No copy was returned for this slot.']]);
    expect(r.unresolved.map((x) => [x.path, x.rule])).toEqual([['modules.1.elements.1.content', 'max-chars'], ['modules.1.elements.2', 'empty']]);
  });
  it('keep what passed when a later round fails, and say why it stopped', async () => {
    const { cfg } = await model(draft({ '1.1': `# ${long}`, '1.2': 'Meet an advisor' }), null), r = await write(cfg);
    expect(findElement(r.doc.modules[0]!, 2)).toMatchObject({ label: 'Meet an advisor' });
    expect(r.stopped).toBe('The provider is rate limiting requests. Try again shortly.'); expect(r.unresolved).toMatchObject([{ rule: 'max-chars', path: 'modules.1.elements.1.content' }]);
    await expect(write((await model(null)).cfg)).rejects.toThrow('rate limiting');
  });
  it('translations: a figure that went missing is asked for once', async () => {
    const start = applyOps(makeDoc(), [{ op: 'update_element', moduleId: 1, elementId: 1, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Save $1,250.50 by April 15' }] }] } }], ctx).doc;
    const others = { '1.2': 'Termin vereinbaren', '1.3': 'Beratung im Gespräch' }, good = '# Bis 15. April 1.250,50 $ sparen';
    const right = await model(draft({ '1.1': good, ...others })), a = await writeCopy(right.cfg, start, ctx, { kind: 'translate', lang: 'de-DE' });
    expect(right.seen).toHaveLength(1); expect([a.unresolved, a.flagged, a.doc.lang]).toEqual([[], [], 'de-DE']);
    const wrong = await model(draft({ '1.1': '# Bis April sparen', ...others }), draft({ '1.1': good })), b = await writeCopy(wrong.cfg, start, ctx, { kind: 'translate', lang: 'de-DE' });
    expect(wrong.seen[1]!.slots).toMatchObject([{ ref: '1.1', problem: '"1,250.50" is missing from the translation. "15" is missing from the translation.' }]); expect(headline(b.doc)).toBe('Bis 15. April 1.250,50 $ sparen');
  });
});

describe('translations', () => {
  it.each([
    ['1,250.50 and 4.5% by April 15', '1.250,50 und 4,5 % bis 15. April'], ['Save $5,000', 'Économisez 5 000 $'], ['Open 9:00 to 10:30', 'Geöffnet von 9 bis 10:30 Uhr'], ['Due 04/15/2026', 'Fällig am 15.04.2026'],
    ['By April 15', '4月15日まで'], ['By April 15', 'Bis 15.04.'], ['A rate of 2.50%', 'Ein Zins von 2,5 %'], ['A rate of 4.125%', 'Ein Zins von 4,125 %'], ['45 minutes', '٤٥ دقيقة'], ['Two advisors, $5k', '2 Berater, 5.000 $'], ['1,000,000 members', '1.000.000 Mitglieder'], ['0% interest, $5.00 fee', '0 % Zinsen, 5 $ Gebühr'], ['See {{rate_2026}} at https://acme.example/2026', 'Siehe {{rate_2026}}'],
  ])('reads "%s" and "%s" as the same figures', (before, after) => { expect(figureFlags(before, after)).toEqual([]); });
  it('names a figure that was added, dropped or changed', () => {
    const say = (a: string, b: string) => figureFlags(a, b).map((f) => `${f.type} ${f.text}`);
    expect(say('Meet for 45 minutes', 'Une heure')).toEqual(['dropped 45']); expect(say('Save today', 'Sparen Sie 20 %')).toEqual(['added 20']);
    expect(say('Rate of 4.5%', 'Zins von 5,4 %')).toEqual(['added 5,4', 'dropped 4.5']); expect(say('Rate of 4.5%', 'Zins von 4,05 %')).toEqual(['added 4,05', 'dropped 4.5']); expect(say('Rate of 4.5%', 'Zins von 45 %')).toEqual(['added 45', 'dropped 4.5']);
    expect(say('Due 04/15/2026', 'Fällig am 16.04.2026')).toEqual(['added 16.04.2026', 'dropped 15']); expect(say('Save $1,250', 'Sparen Sie 1.520 $')).toEqual(['added 1.520', 'dropped 1,250']);
  });
  it('send back a lost figure and a missed term together, once, and use the repair', async () => {
    const start = applyOps(makeDoc(), [{ op: 'update_settings', preheader: 'A 45 minute review' }], ctx).doc, all = { subject: 'Voraus planen', '1.1': 'Voraus planen', '1.2': 'Beratung buchen', '1.3': 'Berater im Gespräch' };
    const { cfg, seen } = await model(edits({ ...all, preheader: 'Ein kurzer Termin' }), edits({ preheader: 'Eine Beratung in 45 Minuten' }));
    const r = await localizeDoc(cfg, start, ctx, { targetLang: 'de-DE', glossary: [{ source: 'review', target: 'Beratung' }] });
    expect(seen).toHaveLength(2); expect(seen[1]!.copy).toMatchObject([{ ref: 'preheader', problem: 'Keep the figure "45", written the way de-DE writes it. Use "Beratung" for "review".' }]);
    expect(r.changes.find((c) => c.target.setting === 'preheader')).toMatchObject({ after: 'Eine Beratung in 45 Minuten', flags: [] }); expect(r.glossaryChecks.every((g) => g.matched)).toBe(true); expect(r.refused).toEqual([]);
  });
  it('ask once for a line the model left out, and name it if it never comes', async () => {
    const most = { subject: 'Voraus planen', preheader: 'Ein Termin', '1.1': 'Voraus planen', '1.2': 'Termin buchen' }, whole = await model(edits(most), edits({ '1.3': 'Berater im Gespräch' })), ok = await localizeDoc(whole.cfg, makeDoc(), ctx, { targetLang: 'de-DE' });
    expect(whole.seen).toHaveLength(2); expect(whole.seen[1]!.copy).toMatchObject([{ ref: '1.3', problem: 'No translation was returned for this item.' }]); expect(ok.changes).toHaveLength(5); expect(ok.cannot).toEqual([]);
    const { cfg, seen } = await model(edits(most), edits({})), r = await localizeDoc(cfg, makeDoc(), ctx, { targetLang: 'de-DE' });
    expect(seen).toHaveLength(2); expect(r.changes).toHaveLength(4); expect(r.cannot).toEqual([expect.stringMatching(/^No translation came back for [^,]+\. That copy stays as it is\.$/)]);
  });
  it('never lose a link or a {{tag}}, suggested or written into a linked version', async () => {
    const start = applyOps(makeDoc(), [{ op: 'update_element', moduleId: 1, elementId: 1, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Plan ahead, {{first_name|you}}', link: { url: 'https://www.acme.example/plan' } }] }] } }], ctx); expect(start.declined).toEqual([]);
    const bare = '# Voraus planen', whole = '# [Voraus planen, {{first_name|du}}](https://www.acme.example/plan)', problem = 'Keep the link to https://www.acme.example/plan. Keep the personalization "{{first_name}}".', rest = { '1.2': 'Termin buchen', '1.3': 'Berater im Gespräch' };
    const a = await model(edits({ ...rest, '1.1': bare, subject: 'Voraus planen', preheader: 'Ein Termin' }), edits({ '1.1': whole })), suggested = await localizeDoc(a.cfg, start.doc, ctx, { targetLang: 'de-DE' });
    expect(a.seen[1]!.copy).toMatchObject([{ ref: '1.1', problem }]); expect(headline(suggested.doc)).toBe('Voraus planen, {{first_name|du}}');
    const b = await model(draft({ ...rest, '1.1': bare }), draft({ '1.1': whole })), written = await writeCopy(b.cfg, start.doc, ctx, { kind: 'translate', lang: 'de-DE' });
    expect(b.seen[1]!.slots).toMatchObject([{ ref: '1.1', problem }]); expect(headline(written.doc)).toBe('Voraus planen, {{first_name|du}}');
    const c = await model(draft({ ...rest, '1.1': bare })), never = await writeCopy(c.cfg, start.doc, ctx, { kind: 'translate', lang: 'de-DE' });
    expect(headline(never.doc)).toBe('Plan ahead, {{first_name|you}}'); expect(never.unresolved.map((x) => x.rule)).toEqual(['link-removed', 'dropped-fact']);
  });
});

describe('A/B ideas', () => {
  const idea = (value: string) => ({ target: 'subject', label: 'L', angle: 'a', hypothesis: 'Does it help?', value }), ideas = (...v: string[]) => ({ variants: v.map(idea), cannot: [] });
  const run = (cfg: LlmConfig) => proposeAbVariants(cfg, makeDoc(), ctx, { focus: 'subject', count: 2 });
  it('keep a version that states something new, marked, only when the second try leaves a gap', async () => {
    const { cfg, seen } = await model(ideas('Save 25% today', 'Plan with us'), ideas(long)), r = await run(cfg);
    expect(seen).toHaveLength(2); expect(seen[1]!.targets).toMatchObject([{ needed: 1, problem: '"25%" is not in the email or the brief. Remove it.' }]);
    expect(r.variants.map((v) => [v.id, v.after, v.flags.map((f) => f.text)])).toEqual([['v1', 'Plan with us', []], ['v2', 'Save 25% today', ['25%']]]);
    expect(r.refused.map((x) => x.rule)).toEqual(['max-chars']);
  });
  it('ask again when too few came back', async () => {
    const { cfg, seen } = await model(ideas('Plan with us'), ideas('Plan for spring')), r = await run(cfg);
    expect(seen[1]!.targets).toMatchObject([{ needed: 1, problem: 'Fewer versions came back than needed.' }]); expect(r.variants.map((v) => v.after)).toEqual(['Plan with us', 'Plan for spring']);
  });
});
