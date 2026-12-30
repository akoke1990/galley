import { strToU8, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { elementText, findElement, richText } from '@galley/ast';
import { applyOps } from '@galley/governance';
import { ctx, makeDoc, set } from '../../governance/test/fixtures.js';
import { mockComplete } from '../src/mock.js';
import { blocksMd, complete, mdBlocks, readBrief, slotsOf, writeCopy, type LlmConfig } from '../src/index.js';

const brief = '# Spring review\nHeadline: Plan for spring\nCTA: Book a review\n\nOur advisors review your plan with you each spring, in person or by video.';
let server: Server | undefined;
afterEach(() => { server?.close(); server = undefined; });
/** A local OpenAI-compatible endpoint. Records requests and answers from a script. */
async function endpoint(answers: ((slots: { ref: string }[]) => object | string)[], status = 200): Promise<{ cfg: LlmConfig; seen: { body: string; auth?: string }[] }> {
  const seen: { body: string; auth?: string }[] = [];
  server = createServer((q, r) => { let body = ''; q.on('data', (c) => (body += c)); q.on('end', () => {
    seen.push({ body, auth: q.headers.authorization });
    const user = (JSON.parse(body) as { messages: { content: string }[] }).messages[1]!.content, slots = (JSON.parse(/<slots>\n([\s\S]+)\n<\/slots>/.exec(user)![1]!) as { slots: { ref: string }[] }).slots;
    const a = answers[Math.min(seen.length, answers.length) - 1]!(slots);
    r.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(status === 200 ? { choices: [{ message: { role: 'assistant', content: typeof a === 'string' ? a : JSON.stringify(a) } }] } : { error: { message: 'secret detail sk-123' } }));
  }); });
  await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
  return { cfg: { provider: 'compatible', model: 'local', baseUrl: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1`, apiKey: 'k1' }, seen };
}

describe('drafting', () => {
  it('sample writer breaks a rule first, then repairs it', async () => {
    const r = await writeCopy({ provider: 'mock', model: 'sample' }, makeDoc(), ctx, { kind: 'brief', brief, lang: 'en-US' });
    expect(r.rounds[0]!.declined.map((d) => d.rule)).toContain('prohibited-term');
    expect(r.unresolved).toEqual([]);
    expect(elementText(findElement(r.doc.modules[0]!, 1)!)).toBe('Plan for spring');
    expect(r.doc.settings.subject).toBe('Plan for spring');
    // The accepted operations alone reproduce the result, so the API can replay them through its own write path.
    expect(applyOps(makeDoc(), r.ops, ctx)).toMatchObject({ doc: r.doc, declined: [] });
  });
  it('sample writer uses each fact once, and only where it is true for everyone', () => {
    const facts = ['A year-end review covers cash needs, tax-aware giving and beneficiary updates.', 'Reviews take about 45 minutes, by video or in a branch.', 'High Net Worth clients meet with their dedicated advisor and an estate specialist.'];
    const slot = (ref: string, current: string) => ({ ref, module: 'M', purpose: ref, kind: 'text' as const, current, heading: current.startsWith('#') });
    const out = mockComplete({ round: 1, task: 'brief', lang: 'en-US', brand: ctx.brand, subject: { maxChars: 80 }, preheader: { maxChars: 100 }, brief: `Campaign: Year-End Planning Review\nAudience: High Net Worth, Mass Affluent and Standard clients\n\n${facts.map((f) => `- ${f}`).join('\n')}`,
      slots: [slot('headline', '# A plan'), slot('intro', 'Meet us.'), slot('letter', 'Hello {{first_name|there}},\n\nIt is a good time to check your plan.'), slot('list', '- Recent statements\n- Your goals')] }) as { preheader: string; copy: { ref: string; text: string }[] };
    expect(Object.fromEntries(out.copy.map((c) => [c.ref, c.text]))).toEqual({ headline: '# Year-End Planning Review', intro: facts[1], letter: `Hello {{first_name|there}},\n\n${facts[0]}`, list: '- Recent statements\n- Your goals' }); expect(out.preheader).toBe(facts[0]);
    const none = mockComplete({ round: 0, task: 'brief', lang: 'en-US', brand: ctx.brand, subject: '', preheader: '', brief: 'Plan for spring', slots: [slot('headline', '# A plan'), slot('sign-off', 'Your Acme advisory team')] }) as typeof out; expect(none.copy[1]!.text).toBe('Your Acme advisory team');
  });
  it('never exposes locked content and ignores refs it did not offer', async () => {
    expect(slotsOf(makeDoc()).map((s) => s.ref)).toEqual(['1.1', '1.2']);
    const { cfg } = await endpoint([() => ({ subject: 'Hi', preheader: '', copy: [{ ref: '2.1', text: 'No risk at all' }, { ref: '1.2', text: 'Book your review' }, { ref: '1.1', text: '# Hello' }] })]);
    const r = await writeCopy(cfg, makeDoc(), ctx, { kind: 'brief', brief, lang: 'en-US' });
    expect(r.doc.modules[1]).toEqual(makeDoc().modules[1]);
    expect(findElement(r.doc.modules[0]!, 2)).toMatchObject({ label: 'Book your review' });
  });
  it('gives up after three rounds, keeps approved copy and reports what is unresolved', async () => {
    const { cfg, seen } = await endpoint([(slots) => ({ subject: 'Ok', preheader: 'Ok', copy: slots.map((s) => ({ ref: s.ref, text: 'x'.repeat(99) })) })]);
    const r = await writeCopy(cfg, makeDoc(), ctx, { kind: 'brief', brief, lang: 'en-US' });
    expect(seen).toHaveLength(3);
    expect(seen[1]!.body).toContain('99 characters; the limit is 40');
    expect(r.unresolved).toHaveLength(2);
    expect(r.doc.modules).toEqual(makeDoc().modules);
  });
  it('rejects malformed output and hides provider error details', async () => {
    const bad = await endpoint([() => 'not json']);
    await expect(writeCopy(bad.cfg, makeDoc(), ctx, { kind: 'brief', brief, lang: 'en-US' })).rejects.toThrow('valid JSON');
    server!.close();
    const denied = await endpoint([() => ({})], 401);
    await expect(complete(denied.cfg, { system: '', user: '<slots>\n{"slots":[]}\n</slots>', schema: {}, meta: {} })).rejects.toThrow(/^The provider rejected the API key\.$/);
    expect(denied.seen[0]!.auth).toBe('Bearer k1');
  });
  it('translates audience versions too', async () => {
    const doc = applyOps(makeDoc(), [{ op: 'apply_segment_set', moduleId: 1, set, segments: [{ segment: 'hnw', elements: [{ id: 1, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Private' }] }] } }] }] }], ctx).doc;
    const r = await writeCopy({ provider: 'mock', model: 'sample' }, doc, ctx, { kind: 'translate', lang: 'de-DE' });
    expect(r.doc.lang).toBe('de-DE');
    expect(richText(r.doc.modules[0]!.dynamic!.versions.find((v) => v.segmentId === 'hnw')!.overrides[1]!.content!)).toBe('[de-DE] Private');
  });
});
it('Markdown round-trips headings, lists, bold and links', () => {
  const md = '# Title\n\nHello **there**, see [the plan](https://www.acme.example/plan)\n\n- One\n- Two';
  expect(blocksMd(mdBlocks(md))).toBe(md);
  expect(mdBlocks('Intro\n\n• a\n• b')[1]).toMatchObject({ type: 'list', ordered: false });
});
describe('briefs', () => {
  it('reads text and refuses binaries and empty files', async () => {
    expect(await readBrief(Buffer.from('a\r\n\r\n\r\n\r\nb'))).toBe('a\n\nb');
    await expect(readBrief(new Uint8Array([0x89, 0x50, 0xff, 0]), 'x.png')).rejects.toThrow('x.png is not a supported type');
    await expect(readBrief(Buffer.from('  '))).rejects.toThrow('No text');
  });
  it('reads real Word and PDF files', async () => {
    const docx = zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8('<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Spring savings campaign</w:t></w:r></w:p><w:p><w:r><w:t>Call to action: Open an account</w:t></w:r></w:p></w:body></w:document>'),
    });
    const word = await readBrief(docx, 'brief.docx'); expect(word).toContain('Spring savings campaign'); expect(word).toContain('Call to action: Open an account');
    const pdf = await PDFDocument.create(); pdf.addPage().drawText('Autumn mortgage campaign'); pdf.addPage().drawText('Second page details');
    const text = await readBrief(await pdf.save(), 'brief.pdf'); expect(text).toContain('Autumn mortgage campaign'); expect(text).toContain('Second page details');
  });
});
