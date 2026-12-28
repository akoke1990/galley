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
const insert = (modules: Def[], images: Record<string, Uint8Array> = { 'https://cdn.acme.example/a.png': new Uint8Array([1]) }) => send({ type: 'insert', libraryId: 'lib', modules, fonts: brand.fonts, images, palette: brand.palette.map((c) => c.hex) });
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
});
