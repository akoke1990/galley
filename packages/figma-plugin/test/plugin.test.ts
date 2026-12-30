import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';
import { ElementPatch, ModuleDef, findElement, elementText, type Doc, type ModuleDef as Def } from '@galley/ast';
import { applyOps, type Declined, type Op } from '@galley/governance';
import { brand, ctx, library, makeDoc, modules as fixture } from '../../governance/test/fixtures.js';
import type { Reading, ToUi } from '../src/types.js';
import { componentToModule } from '../src/serialize.js';
import { FakeFigma, FakeNode } from './fake-figma.js';

const dist = (f: string) => readFileSync(new URL(`../dist/${f}`, import.meta.url), 'utf8');
const red = [{ type: 'SOLID', color: { r: 1, g: 0, b: 170 / 255 } }], navy = [{ type: 'SOLID', color: { r: 11 / 255, g: 37 / 255, b: 69 / 255 } }];
const el = { visible: true, guardrails: {} };
const rich: Def = { key: 'story', name: 'Story', category: 'body', rationale: 'Tells a story', role: 'content', channels: ['email'], version: 3, updatePolicy: 'optional', style: { background: '#FFFFFF' }, variations: [], rows: [
  { columns: [{ width: 50, elements: [{ ...el, id: 1, type: 'text', name: 'Body', style: { color: '#0B2545' }, content: [
    { type: 'heading', level: 2, runs: [{ text: 'Line one\nline two' }] },
    { type: 'paragraph', runs: [{ text: 'Read ' }, { text: 'the outlook', bold: true, italic: true, link: { url: 'https://www.acme.example/outlook', tracking: { utm_content: 'body' } } }, { text: ' or ' }, { text: 'opt out', link: { url: '{{system.unsubscribe}}' } }, { text: ' gold', color: '#C9A227' }] },
    { type: 'list', ordered: false, items: [[{ text: 'First' }], [{ text: 'Second', bold: true }]] },
  ] }] }, { width: 50, elements: [{ ...el, id: 2, type: 'table', name: 'Rates', caption: 'Rates', headers: ['Term', 'Rate'], rows: [['1 year', '4%']], style: {} }, { ...el, id: 3, type: 'divider', style: {} }] }] },
] };

let figma: FakeFigma;
/** Runs the real built bundle, not the source, the way Figma would. */
async function send(m: object): Promise<ToUi[]> { const from = figma.sent.length; figma.ui.onmessage(m); await new Promise((r) => setTimeout(r, 5)); return figma.sent.slice(from) as unknown as ToUi[]; }
function boot(fonts?: ConstructorParameters<typeof FakeFigma>[0]) { figma = new FakeFigma(fonts); vm.runInNewContext(dist('code.js'), { figma, __html__: '', console }); }
const insert = (modules: Def[], images: Record<string, Uint8Array> = { 'https://cdn.acme.example/a.png': new Uint8Array([1]) }) => send({ type: 'insert', libraryId: 'lib', modules, fonts: brand.fonts, images, palette: brand.palette.map((c) => c.hex), spacing: brand.spacing });
async function read(): Promise<{ reading: Reading; checks: Declined[] }> { const m = (await send({ type: 'read' })).find((x) => x.type === 'reading' || x.type === 'error'); if (m?.type !== 'reading') throw new Error(m?.type === 'error' ? m.message : 'no reply'); return m; }
const element = (id: number, module = 0) => figma.currentPage.findAll((n) => n.getPluginData('galley') === 'module')[module]!.find((n) => n.getPluginData('galley') === 'element' && n.getPluginData('id') === String(id));
const part = (id: number, role: string) => element(id).find((n) => n.getPluginData('role') === role);
const patches = (r: Reading) => r.modules.flatMap((m) => m.elements);
beforeEach(() => boot());

describe('build output', () => {
  it('has a valid manifest and no Node modules or modern syntax Figma rejects', () => {
    const m = JSON.parse(dist('manifest.json')) as Record<string, unknown>;
    expect(m).toMatchObject({ api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'], documentAccess: 'dynamic-page', networkAccess: { devAllowedDomains: ['http://localhost:4710'] } });
    for (const f of ['code.js', 'ui.html']) expect(dist(f)).not.toMatch(/node:crypto|require\("/);
    expect(dist('code.js')).not.toMatch(/\?\?|\?\.[a-z[(]/i);
    expect(dist('ui.html').match(/<script>/g)).toHaveLength(1);
  });
});

describe('insert', () => {
  it('builds modules in order inside one email and tells the UI', async () => {
    const out = await insert([...fixture, rich]);
    expect(out).toEqual([{ type: 'inserted', count: 3, notices: [] }]);
    const emails = figma.currentPage.children!;
    expect(emails).toHaveLength(1);
    expect(emails[0]!.children!.map((n) => n.getPluginData('key'))).toEqual(['hero', 'footer', 'story']);
    expect(element(1, 1).locked).toBe(true);
    await insert([rich]);
    expect(figma.currentPage.children).toHaveLength(1);
    expect(emails[0]!.children).toHaveLength(4);
  });
  it('falls back to an installed font and keeps the brand font on record', async () => {
    boot([{ fontName: { family: 'Inter', style: 'Regular' } }]);
    const [m] = await insert([rich]);
    expect(m).toMatchObject({ type: 'inserted' });
    expect((m as { notices: { message: string }[] }).notices.map((n) => n.message)).toEqual([expect.stringContaining('Georgia isn\'t available'), expect.stringContaining('Arial isn\'t available')]);
    expect(figma.currentPage.find((n) => n.name === 'Heading 2').getPluginData('font')).toBe('Georgia, serif');
    expect(patches((await read()).reading)).toEqual([]);
  });
  it('still inserts when a picture is unavailable', async () => { await insert(fixture, {}); expect(patches((await read()).reading)).toEqual([]); });
});

describe('push', () => {
  it('sends nothing for untouched modules', async () => {
    await insert([...fixture, rich]);
    const { reading, checks } = await read();
    expect(patches(reading)).toEqual([]); expect(checks).toEqual([]); expect(reading.images).toEqual([]);
    expect(reading.modules.map((m) => [m.key, m.version, m.order])).toEqual([['hero', 1, 0], ['footer', 1, 1], ['story', 3, 2]]);
    expect(reading.notices.map((n) => n.message)).toEqual([expect.stringContaining('non-standard link')]);
  });
  it('turns copy, color, size and button edits into patches', async () => {
    await insert(fixture);
    part(1, 'block').characters = 'Plan further ahead';
    const button = part(2, 'button'), label = part(2, 'label');
    label.characters = 'Meet an advisor'; label.setRangeHyperlink(0, 15, { type: 'URL', value: 'https://www.acme.example/meet' }); button.fills = red; button.cornerRadius = 8;
    const { reading, checks } = await read();
    expect(patches(reading)).toEqual([
      { id: 1, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Plan further ahead' }] }] } },
      { id: 2, patch: { label: 'Meet an advisor', url: 'https://www.acme.example/meet', style: { background: '#FF00AA', radius: 8 } } },
    ]);
    expect(checks).toEqual([expect.objectContaining({ rule: 'off-palette', path: 'modules.0.elements.2.style.background' })]);
  });
  it('recoloring a whole text changes its style, not its copy', async () => {
    await insert([rich]);
    for (const b of element(1).findAll((n) => n.type === 'TEXT')) b.setRangeFills(0, b.characters.length, red);
    expect(patches((await read()).reading)).toEqual([{ id: 1, patch: { style: { color: '#FF00AA' } } }]);
  });
  it('keeps tracking, scripted links and untouched blocks when nearby copy changes', async () => {
    await insert([rich]);
    const p = element(1).find((n) => n.name === 'Paragraph'), list = element(1).find((n) => n.name === 'List');
    // Insert "now " after "Read ", as typing would.
    const segs = p.getStyledTextSegments(['fills', 'fontName', 'fontSize', 'textDecoration', 'hyperlink', 'listOptions']);
    p.characters = `Read now ${segs.slice(1).map((s) => String(s.characters)).join('')}`;
    let at = 9;
    p.setRangeFontName(0, 9, segs[0]!.fontName as never);
    for (const s of segs.slice(1)) { const e = at + String(s.characters).length; p.setRangeFontName(at, e, s.fontName as never); p.setRangeFills(at, e, s.fills); if (s.hyperlink) p.setRangeHyperlink(at, e, s.hyperlink); p.setRangeTextDecoration(at, e, s.textDecoration); at = e; }
    list.characters = 'First\nSecond\nThird'; list.setRangeListOptions(0, 18, { type: 'UNORDERED' });
    const src = rich.rows[0]!.columns[0]!.elements[0]!, content = patches((await read()).reading)[0]!.patch.content!;
    expect(content[0]).toEqual(src.type === 'text' && src.content[0]);
    expect(content[1]).toEqual({ type: 'paragraph', runs: [{ text: 'Read now ' }, { text: 'the outlook', bold: true, italic: true, link: { url: 'https://www.acme.example/outlook', tracking: { utm_content: 'body' } } }, { text: ' or ' }, { text: 'opt out', link: { url: '{{system.unsubscribe}}' } }, { text: ' gold', color: '#C9A227' }] });
    expect(content[2]).toEqual({ type: 'list', ordered: false, items: [[{ text: 'First' }], [{ text: 'Second' }], [{ text: 'Third' }]] });
  });
  it('edits table cells and custom text values, but not fixed ones', async () => {
    const custom: Def = { ...fixture[0]!, key: 'custom', rows: [{ columns: [{ width: 100, elements: [{ ...el, id: 9, type: 'custom', name: 'Offer', html: '<p>{{a}}{{b}}</p>', variables: [{ key: 'a', label: 'A', type: 'text', value: 'one', editable: true }, { key: 'b', label: 'B', type: 'text', value: 'two', editable: false }] }] }] }] };
    await insert([rich, custom]);
    for (const n of element(9, 1).findAll((x) => x.type === 'TEXT')) n.characters = 'changed';
    figma.currentPage.find((n) => n.getPluginData('role') === 'row.0.1').characters = '5%';
    expect(patches((await read()).reading)).toEqual([{ id: 2, patch: { rows: [['1 year', '5%']] } }, { id: 9, patch: { variables: { a: 'changed' } } }]);
  });
  it('never exports a locked edit, says so, and restores the original', async () => {
    await insert(fixture);
    const t = element(1, 1).find((n) => n.type === 'TEXT');
    t.characters = 'No risk at all.';
    const { reading } = await read();
    expect(patches(reading)).toEqual([]);
    expect(reading.notices).toEqual([expect.objectContaining({ level: 'blocked', message: expect.stringContaining('is locked') as string, node: element(1, 1).id })]);
    expect(element(1, 1).find((n) => n.type === 'TEXT').characters).toBe('Investing involves risk.');
    expect(element(1, 1).locked).toBe(true);
    expect((await read()).reading.notices).toEqual([]);
  });
  it('reports added layers and copies as dropped', async () => {
    await insert(fixture);
    const sticker = figma.createRectangle(); sticker.name = 'Sticker'; element(1).appendChild(sticker);
    const loose = figma.createText(); loose.name = 'Loose'; element(1).parent!.appendChild(loose);
    const { reading } = await read();
    expect(patches(reading)).toEqual([]);
    expect(reading.notices.map((n) => n.message)).toEqual([expect.stringMatching(/"Sticker".*dropped/), expect.stringMatching(/"Loose".*dropped/)]);
  });
  it('hides a deleted element only where that is allowed', async () => {
    await insert(fixture);
    element(3).remove(); element(2).remove();
    const { reading } = await read();
    expect(patches(reading)).toEqual([{ id: 3, patch: { visible: false } }]);
    expect(reading.notices.map((n) => n.message).join()).toContain('Main button was deleted from Hero, but it must stay');
  });
  it('exports a swapped picture with its new size and asks for a new description', async () => {
    await insert(fixture);
    const pic = part(3, 'image'); pic.fills = [{ type: 'IMAGE', imageHash: 'new', scaleMode: 'FILL' }]; pic.resize(500, 250);
    const { reading } = await read();
    expect(reading.images).toEqual([expect.objectContaining({ order: 0, elementId: 3, bytes: new Uint8Array([1, 2, 3]) })]);
    expect(patches(reading)).toEqual([{ id: 3, patch: { width: 500, height: 250 } }]);
    expect(reading.notices[0]!.message).toContain('alternative text did not');
    await send({ type: 'set-alt', node: pic.id, alt: 'Two people reviewing a plan' });
    const again = (await read()).reading;
    expect(patches(again)[0]!.patch.alt).toBe('Two people reviewing a plan'); expect(again.notices).toEqual([]);
  });
  it('follows layer order and refuses to guess between two emails', async () => {
    await insert([rich, fixture[0]!]);
    const email = figma.currentPage.children![0]!; email.insertChild(0, email.children![1]!);
    expect((await read()).reading.modules.map((m) => m.key)).toEqual(['hero', 'story']);
    const other = figma.createFrame(); other.setPluginData('galley', 'email'); figma.currentPage.appendChild(other);
    figma.currentPage.selection = [];
    await expect(read()).rejects.toThrow('more than one Galley email');
  });
  it('explains an empty page', async () => { await expect(read()).rejects.toThrow('no Galley modules'); });
});

it('round trip: Figma edits land through the real policy engine, and bad ones are declined', async () => {
  await insert(fixture);
  part(1, 'block').characters = 'Plan your next decade'; part(2, 'button').fills = red; part(2, 'label').characters = 'Talk to an advisor';
  const { reading } = await read(), ops = patches(reading).map(({ id, patch }): Op => ({ op: 'update_element', moduleId: 1, elementId: id, patch: ElementPatch.parse(patch) })), r = applyOps(makeDoc(), ops, ctx), hero = (r.doc as Doc).modules[0]!;
  expect(elementText(findElement(hero, 1)!)).toBe('Plan your next decade');
  expect(findElement(hero, 2)).toMatchObject({ label: 'Talk to an advisor', style: { background: '#0B2545' } });
  expect(r.declined.map((d) => d.rule)).toEqual(['off-palette']);
  expect(library.fixedFooter).toBe('footer');
});

describe('component to module', () => {
  const frame = (type: string, dir: string, w: number, ...kids: FakeNode[]) => { const f = figma.make(type); f.layoutMode = dir; f.width = w; f.height = 200; kids.forEach((k) => f.appendChild(k)); return f; };
  const words = async (t: string, size = 16, url?: string) => { await figma.loadFontAsync({ family: 'Inter', style: 'Regular' }); const n = figma.createText(); n.characters = t; n.fontSize = size; n.setRangeFills(0, t.length, navy); if (url) n.setRangeHyperlink(0, t.length, { type: 'URL', value: url }); return n; };
  it('makes a valid module with columns, heading, button and picture', async () => {
    const button = frame('FRAME', 'HORIZONTAL', 160, await words('See plans', 16, 'https://www.acme.example/plans')); button.fills = navy; button.height = 44;
    const pic = figma.createRectangle(); pic.name = 'Garden'; pic.fills = [{ type: 'IMAGE', imageHash: 'h' }]; pic.resize(200, 100);
    const root = frame('COMPONENT', 'VERTICAL', 600, await words('Welcome', 30), frame('FRAME', 'HORIZONTAL', 600, pic, frame('FRAME', 'VERTICAL', 400, await words('Copy'), button))); root.name = 'Split promo';
    const r = componentToModule(root as never);
    if ('error' in r) throw new Error(r.error);
    const def = ModuleDef.parse(r.module);
    expect(def.key).toBe('split_promo');
    expect(def.rows.map((x) => x.columns.map((c) => [c.width, c.elements.map((e) => e.type)]))).toEqual([[[100, ['text']]], [[33, ['image']], [67, ['text', 'button']]]]);
    expect(r.images).toHaveLength(1); expect(r.notices).toEqual([]);
  });
  it('explains what is wrong', async () => {
    expect(componentToModule(frame('FRAME', 'VERTICAL', 1) as never)).toEqual({ error: 'Select one component or instance.' });
    expect(componentToModule(frame('COMPONENT', 'NONE', 1) as never)).toEqual({ error: 'The component needs horizontal or vertical auto layout.' });
    const b = frame('FRAME', 'HORIZONTAL', 100, await words('Go')); b.fills = navy; b.height = 40;
    expect(componentToModule(frame('COMPONENT', 'VERTICAL', 600, b) as never)).toMatchObject({ notices: [{ level: 'blocked' }] });
  });
  it('converts an empty transparent frame into a spacer element', async () => {
    const gap = frame('FRAME', 'VERTICAL', 600); gap.height = 16;
    const root = frame('COMPONENT', 'VERTICAL', 600, await words('Headline', 28), gap, await words('Body copy', 16)); root.name = 'Spaced block';
    const r = componentToModule(root as never);
    if ('error' in r) throw new Error(r.error);
    const def = ModuleDef.parse(r.module);
    expect(def.rows.map((x) => x.columns[0]!.elements.map((e) => (e.type === 'spacer' ? `spacer:${e.height}` : e.type)))).toEqual([['text'], ['spacer:16'], ['text']]);
  });
});

describe('v2 elements: spacer, social, callout, video', () => {
  const gold = [{ type: 'SOLID', color: { r: 201 / 255, g: 162 / 255, b: 39 / 255 } }];
  const v2Module: Def = {
    key: 'v2_showcase', name: 'V2 Showcase', category: 'body', rationale: 'Showcases v2 elements', role: 'content', channels: ['email'], version: 1, updatePolicy: 'optional', style: { background: '#FFFFFF' }, variations: [],
    rows: [{ columns: [{ width: 100, elements: [
      { ...el, id: 10, type: 'spacer', name: 'Section gap', height: 16 },
      { ...el, id: 11, type: 'social', name: 'Follow us', links: [
        { network: 'linkedin', url: 'https://www.linkedin.com/company/acme', label: 'LinkedIn' },
        { network: 'x', url: 'https://x.com/acme' },
      ], style: { align: 'center', color: '#0B2545', iconSize: 24 }, guardrails: { maxChars: 24 } },
      { ...el, id: 12, type: 'callout', name: 'Key metric', eyebrow: 'Q4 Highlight', metric: '99.4%', body: 'Client retention across wealth accounts.', style: { background: '#FFFFFF', accentColor: '#C9A227', color: '#0B2545', fontSize: 15, radius: 8 }, guardrails: { maxChars: 80 } },
      { ...el, id: 13, type: 'video', name: 'Outlook briefing', thumbnailSrc: 'https://cdn.acme.example/thumb.png', videoUrl: 'https://www.acme.example/watch', alt: 'Advisor presenting the Q4 outlook', playLabel: 'Watch briefing', width: 536, height: 300, style: { align: 'center', radius: 6, buttonColor: '#0B2545' }, guardrails: { requireAlt: true, maxChars: 40 } },
    ] }] }],
  };
  const v2Ctx = { ...ctx, modules: [...ctx.modules, v2Module] };
  const makeV2Doc = (): Doc => ({
    ...makeDoc(),
    modules: [
      { id: 1, key: v2Module.key, version: v2Module.version, name: v2Module.name, role: v2Module.role, style: v2Module.style, rows: structuredClone(v2Module.rows) },
      makeDoc().modules[1]!,
    ],
  });

  it('pull: inserts all four v2 elements cleanly and emits zero patches when untouched', async () => {
    const out = await insert([v2Module], { 'https://cdn.acme.example/thumb.png': new Uint8Array([1, 2]) });
    expect(out).toEqual([{ type: 'inserted', count: 1, notices: [] }]);
    // Spacer is transparent with exact height
    const sp = part(10, 'spacer');
    expect(sp.type).toBe('FRAME'); expect(sp.fills).toEqual([]); expect(sp.height).toBe(16);
    // Social is a horizontal row of labeled link nodes
    const socialRow = part(11, 'social');
    expect(socialRow.layoutMode).toBe('HORIZONTAL');
    expect(socialRow.children!.map((c) => [c.getPluginData('role'), c.characters])).toEqual([['social.0', 'LinkedIn'], ['social.1', 'X']]);
    // Callout has card, accent bar, eyebrow, metric, body
    expect(part(12, 'callout').type).toBe('FRAME');
    expect(part(12, 'accent').width).toBe(4);
    expect([part(12, 'eyebrow').characters, part(12, 'metric').characters, part(12, 'body').characters]).toEqual(['Q4 Highlight', '99.4%', 'Client retention across wealth accounts.']);
    // Video has thumbnail image + play overlay bar
    expect(part(13, 'image').width).toBe(536);
    expect(part(13, 'playLabel').characters).toBe('Watch briefing');
    const { reading, checks } = await read();
    expect(patches(reading)).toEqual([]); expect(checks).toEqual([]); expect(reading.images).toEqual([]); expect(reading.notices).toEqual([]);
  });

  it('spacer: validates resized height against Brand Book spacing scale in precheck and policy engine', async () => {
    await insert([v2Module], { 'https://cdn.acme.example/thumb.png': new Uint8Array([1, 2]) });
    const sp = part(10, 'spacer');
    // Valid Brand Book spacing value (8 is in brand.spacing [8, 16])
    sp.resize(536, 8);
    let r = await read();
    expect(patches(r.reading)).toEqual([{ id: 10, patch: { height: 8 } }]);
    expect(r.checks).toEqual([]);
    const okOps = patches(r.reading).map(({ id, patch }): Op => ({ op: 'update_element', moduleId: 1, elementId: id, patch: ElementPatch.parse(patch) }));
    const applied = applyOps(makeV2Doc(), okOps, v2Ctx);
    expect(applied.declined).toEqual([]);
    expect(findElement(applied.doc.modules[0]!, 10)).toMatchObject({ type: 'spacer', height: 8 });

    // Off-scale spacing value (20 is not in [8, 16]) -> flagged in precheck AND declined by policy engine
    sp.resize(536, 20);
    r = await read();
    expect(patches(r.reading)).toEqual([{ id: 10, patch: { height: 20 } }]);
    expect(r.checks).toEqual([expect.objectContaining({ rule: 'spacing', path: 'modules.0.elements.10.height', attempted: 20, allowed: [8, 16] })]);
    const badOps = patches(r.reading).map(({ id, patch }): Op => ({ op: 'update_element', moduleId: 1, elementId: id, patch: ElementPatch.parse(patch) }));
    const rejected = applyOps(makeV2Doc(), badOps, v2Ctx);
    expect(rejected.declined).toEqual([expect.objectContaining({ rule: 'spacing', attempted: 20 })]);
  });

  it('social: edits labels, URLs, color and link removal through precheck and policy engine', async () => {
    await insert([v2Module], { 'https://cdn.acme.example/thumb.png': new Uint8Array([1, 2]) });
    const li = part(11, 'social.0'), x = part(11, 'social.1');
    li.characters = 'Acme on LinkedIn';
    li.setRangeHyperlink(0, li.characters.length, { type: 'URL', value: 'https://www.linkedin.com/company/acme-wealth' });
    x.characters = 'Follow on X';
    li.setRangeFills(0, li.characters.length, gold);
    x.setRangeFills(0, x.characters.length, gold);
    const { reading, checks } = await read();
    expect(checks).toEqual([]);
    expect(patches(reading)).toEqual([{
      id: 11,
      patch: {
        links: [
          { network: 'linkedin', url: 'https://www.linkedin.com/company/acme-wealth', label: 'Acme on LinkedIn' },
          { network: 'x', url: 'https://x.com/acme', label: 'Follow on X' },
        ],
        style: { color: '#C9A227' },
      },
    }]);
    const ops = patches(reading).map(({ id, patch }): Op => ({ op: 'update_element', moduleId: 1, elementId: id, patch: ElementPatch.parse(patch) }));
    const applied = applyOps(makeV2Doc(), ops, v2Ctx);
    expect(applied.declined).toEqual([]);
    expect(findElement(applied.doc.modules[0]!, 11)).toMatchObject({ style: { color: '#C9A227' }, links: [expect.objectContaining({ label: 'Acme on LinkedIn' }), expect.objectContaining({ label: 'Follow on X' })] });

    // Off-palette color is caught by precheck
    li.setRangeFills(0, li.characters.length, red);
    x.setRangeFills(0, x.characters.length, red);
    const bad = await read();
    expect(bad.checks).toEqual([expect.objectContaining({ rule: 'off-palette', path: 'modules.0.elements.11.style.color' })]);
  });

  it('callout: edits eyebrow, metric, body, accent bar and card styling with guardrail checks', async () => {
    await insert([v2Module], { 'https://cdn.acme.example/thumb.png': new Uint8Array([1, 2]) });
    part(12, 'eyebrow').characters = 'Annual Report';
    part(12, 'metric').characters = '$4.2B';
    part(12, 'body').characters = 'Assets advised with disciplined governance.';
    part(12, 'accent').fills = navy;
    part(12, 'callout').cornerRadius = 12;
    const { reading, checks } = await read();
    expect(checks).toEqual([]);
    expect(patches(reading)).toEqual([{
      id: 12,
      patch: { eyebrow: 'Annual Report', metric: '$4.2B', body: 'Assets advised with disciplined governance.', style: { accentColor: '#0B2545', radius: 12 } },
    }]);
    const ops = patches(reading).map(({ id, patch }): Op => ({ op: 'update_element', moduleId: 1, elementId: id, patch: ElementPatch.parse(patch) }));
    const applied = applyOps(makeV2Doc(), ops, v2Ctx);
    expect(applied.declined).toEqual([]);
    expect(findElement(applied.doc.modules[0]!, 12)).toMatchObject({ eyebrow: 'Annual Report', metric: '$4.2B', style: { accentColor: '#0B2545', radius: 12 } });

    // Off-palette accentColor and over-limit body are caught by precheck and policy engine
    part(12, 'accent').fills = red;
    part(12, 'body').characters = 'a'.repeat(95);
    const bad = await read();
    expect(bad.checks.map((c) => c.rule).sort()).toEqual(['max-chars', 'off-palette']);
    const badOps = patches(bad.reading).map(({ id, patch }): Op => ({ op: 'update_element', moduleId: 1, elementId: id, patch: ElementPatch.parse(patch) }));
    expect(applyOps(makeV2Doc(), badOps, v2Ctx).declined.map((d) => d.rule).sort()).toEqual(['max-chars', 'off-palette']);
  });

  it('video: edits play label, URL, button color, swapped thumbnail with field thumbnailSrc and alt text', async () => {
    await insert([v2Module], { 'https://cdn.acme.example/thumb.png': new Uint8Array([1, 2]) });
    const thumb = part(13, 'image'), play = part(13, 'play'), playLbl = part(13, 'playLabel');
    playLbl.characters = 'Watch 2-min overview';
    playLbl.setRangeHyperlink(0, playLbl.characters.length, { type: 'URL', value: 'https://www.acme.example/overview' });
    play.fills = gold;
    thumb.fills = [{ type: 'IMAGE', imageHash: 'newThumb', scaleMode: 'FILL' }];
    thumb.resize(500, 280);
    const first = await read();
    expect(first.checks).toEqual([]);
    expect(first.reading.images).toEqual([expect.objectContaining({ order: 0, elementId: 13, field: 'thumbnailSrc', bytes: new Uint8Array([1, 2, 3]) })]);
    expect(first.reading.notices[0]!.message).toContain('alternative text did not');

    await send({ type: 'set-alt', node: thumb.id, alt: 'Portfolio strategist presenting annual overview' });
    const second = await read();
    expect(second.reading.notices).toEqual([]);
    expect(patches(second.reading)).toEqual([{
      id: 13,
      patch: {
        width: 500,
        height: 280,
        alt: 'Portfolio strategist presenting annual overview',
        playLabel: 'Watch 2-min overview',
        videoUrl: 'https://www.acme.example/overview',
        style: { buttonColor: '#C9A227' },
      },
    }]);
    // Simulate upload writing thumbnailSrc onto the patch and applying through the real policy engine
    const patchWithThumb = { ...patches(second.reading)[0]!.patch, thumbnailSrc: 'asset:thumb_new' };
    const applied = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 13, patch: ElementPatch.parse(patchWithThumb) }], v2Ctx);
    expect(applied.declined).toEqual([]);
    expect(findElement(applied.doc.modules[0]!, 13)).toMatchObject({
      thumbnailSrc: 'asset:thumb_new',
      videoUrl: 'https://www.acme.example/overview',
      playLabel: 'Watch 2-min overview',
      alt: 'Portfolio strategist presenting annual overview',
      style: { buttonColor: '#C9A227' },
    });

    // Off-palette play button color is flagged by precheck
    play.fills = red;
    expect((await read()).checks).toEqual([expect.objectContaining({ rule: 'off-palette', path: 'modules.0.elements.13.style.buttonColor' })]);
  });

  it('locked v2 elements restore cleanly without exporting edits', async () => {
    const lockedV2: Def = {
      ...v2Module,
      key: 'v2_locked',
      rows: [{ columns: [{ width: 100, elements: [
        { ...el, id: 20, type: 'spacer', name: 'Fixed gap', height: 16, guardrails: { locked: true } },
        { ...el, id: 21, type: 'video', name: 'Fixed video', thumbnailSrc: 'https://cdn.acme.example/thumb.png', videoUrl: 'https://www.acme.example/watch', alt: 'Locked briefing', width: 536, height: 300, style: {}, guardrails: { locked: true } },
      ] }] }],
    };
    await insert([lockedV2], { 'https://cdn.acme.example/thumb.png': new Uint8Array([1, 2]) });
    part(20, 'spacer').resize(536, 48);
    part(21, 'playLabel').characters = 'Tampered';
    const { reading } = await read();
    expect(patches(reading)).toEqual([]);
    expect(reading.notices).toHaveLength(2);
    expect(reading.notices.every((n) => n.level === 'blocked')).toBe(true);
    expect(part(20, 'spacer').height).toBe(16);
    expect(part(21, 'playLabel').characters).toBe('Watch video');
  });
});
