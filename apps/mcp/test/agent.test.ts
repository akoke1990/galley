import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { addSignatureSamples } from '../../api/src/db/demo-signatures.js';
import { stack, type Stack, type Tool } from './setup.js';

let s: Stack, client: Client, tool: Tool, token: string;
beforeAll(async () => { s = await stack({ campaigns: true }); ({ access: token } = await s.signIn('marketer')); ({ client, tool } = await s.connect(token)); }, 60_000);
afterAll(() => s?.close());

/** Steps share one campaign, in the order an assistant would work. */
describe('an assistant builds a campaign', () => {
  let library: any, template: any, plan: any, id: string, version: number, translation: string;
  const mod = (key: string) => plan.modules.find((m: any) => m.key === key);
  const reread = async () => { plan = (await tool('galley_read_email', { emailId: id })).data; version = plan.email.save_version; };

  it('1. finds the library, its modules and a template', async () => {
    expect((await tool('galley_check_auth')).data).toMatchObject({ signed_in: true, source: 'http-bearer', person: { role: 'marketer' } });
    const list = (await tool('galley_get_libraries')).data;
    expect(list.libraries.map((l: any) => l.key).sort()).toEqual(['retail_banking', 'wealth_management']);
    library = (await tool('galley_get_libraries', { library_key: 'wealth_management' })).data;
    expect(library.settings).toMatchObject({ subject_line_enabled: true, subject_line_max: 60 });
    expect(library.dca_segment_sets).toMatchObject({ supported: true, sets: [{ name: 'Wealth Tiers', segments: ['High Net Worth', 'Mass Affluent', 'Standard'] }] });
    expect(library.modules.every((m: any) => m.rationale)).toBe(true);
    template = (await tool('galley_list_emails', { types: ['template'], library_keys: ['wealth_management'], q: 'invitation' })).data.emails[0];
    expect(template).toMatchObject({ name: 'Client invitation', type: 'template' });
  });
  it('2. reads the brief and the template, then builds a draft in one call', async () => {
    const tools = (await tool('galley_get_brief')).data.work_tools, brief = (await tool('galley_get_brief', { connection_id: tools.find((t: any) => t.provider === 'workfront').connection_id, task_id: 'WF-1001' })).data.brief;
    expect(brief.text).toContain('Year-End Planning Review');
    const src = (await tool('galley_read_email', { emailId: template.id })).data, hero = src.modules[1];
    expect(hero).toMatchObject({ position: 2, key: 'hero_image' });
    const els = hero.rows[0].columns[0].elements;
    expect(src.guardrailProfiles[els[1].guardrails]).toMatchObject({ maxChars: 60 });
    const r = await tool('galley_build_email', {
      name: 'Agent campaign', template_id: template.id, library_key: 'wealth_management', subject_line: 'Your year-end planning review', preheader: 'Choose a time before December 31.', title: 'Planning review', url_tracking: { utm_campaign: 'agent-campaign' }, tags: ['planning'],
      content: [{ position: 2, elements: [{ position: 2, type: 'text', text: 'Book your year-end review' }, { position: 3, type: 'text', text: 'Spend 45 minutes with your advisor.\nMeet by video or in a branch.' }, { position: 4, type: 'button', text: 'Book your planning review', link: { url: 'https://www.acme.example/planning-review' } }, { position: 9, type: 'text', text: 'nowhere' }, { position: 1, type: 'button', text: 'wrong type' }] }, { position: 4, elements: [{ position: 2, type: 'text', text: '- Recent statements\n- Your questions' }] }],
    });
    expect(r.error).toBe(false);
    expect(r.data).toMatchObject({ status: 'partial', declined: [], email: { status: 'draft' } });
    expect(r.data.skipped.map((x: any) => x.where)).toEqual(['module 2 (Hero with image), element 9', 'module 2 (Hero with image), element 1']);
    expect(r.images[0]!.mimeType).toBe('image/png'); expect(Buffer.from(r.images[0]!.data, 'base64').subarray(1, 4).toString()).toBe('PNG');
    id = r.data.email.id; await reread();
    const text = mod('hero_image').rows[0].columns[0].elements;
    expect(text[1].content).toEqual([{ type: 'heading', level: 1, runs: [{ text: 'Book your year-end review' }] }]);
    expect(text[2].content).toHaveLength(2);
    expect(mod('checklist').rows[0].columns[0].elements[1].content[0]).toMatchObject({ type: 'list', ordered: false, items: [[{ text: 'Recent statements' }], [{ text: 'Your questions' }]] });
  });
  it('3. adds, asks when a name is ambiguous, moves and removes modules', async () => {
    const ask = await tool('galley_add_email_module', { emailId: id, moduleName: 'the hero', save_version: version });
    expect(ask.data).toMatchObject({ status: 'needs_choice', options: [{ ordinal: 1, name: 'Hero with image' }, { ordinal: 2, name: 'Statement hero' }] });
    const again = await tool('galley_add_email_module', { emailId: id, moduleName: 'the hero', moduleOrdinal: 2, moduleListToken: 'made-up', save_version: version });
    expect(again.data.status).toBe('needs_choice');
    await reread(); expect(plan.modules).toHaveLength(7);
    const added = await tool('galley_add_email_module', { emailId: id, moduleName: 'the hero', moduleOrdinal: 2, moduleListToken: ask.data.moduleListToken, save_version: version });
    expect(added.data.added.key).toBe('hero_statement');
    expect(added.data.order.at(-1).name).toBe('Wealth legal footer');
    const before = mod('checklist').id, steps = await tool('galley_add_email_module', { emailId: id, moduleName: 'numbered steps', beforeModuleId: String(before), save_version: added.data.email.save_version });
    const order = steps.data.order.map((m: any) => m.id); expect(order.indexOf(steps.data.added.id)).toBe(order.indexOf(before) - 1);
    const none = await tool('galley_add_email_module', { emailId: id, moduleName: 'the countdown timer' }); expect([none.error, none.data.error.code]).toEqual([true, 'NOT_FOUND']);
    const fixed = await tool('galley_add_email_module', { emailId: id, moduleName: 'wealth legal footer' }); expect(fixed.text).toContain('fixed header or footer');
    const el = await tool('galley_delete_email_module', { emailId: id, moduleId: added.data.added.id, removing: 'element', elementId: 1 });
    expect(el.data).toMatchObject({ status: 'needs_confirmation' }); expect(el.data.question).toContain('Introduction');
    const gone = await tool('galley_delete_email_module', { emailId: id, moduleId: added.data.added.id, removing: 'module', save_version: steps.data.email.save_version });
    expect(gone.data.applied).toEqual(['removed Statement hero']);
    await reread();
    const ids = plan.modules.map((m: any) => m.id), swapped = [ids[0], ids[2], ids[1], ...ids.slice(3)], moved = await tool('galley_update_email_content', { emailId: id, new_order: swapped, save_version: version });
    expect(moved.data.applied).toEqual(['reordered modules']);
    await reread(); expect(plan.modules.map((m: any) => m.id)).toEqual(swapped);
  });
  it('4. is told apart why something was refused', async () => {
    const hero = mod('hero_image').id, foot = mod('footer_wealth').id, put = (module: number, el: object, extra = {}) => tool('galley_update_email_content', { emailId: id, modules: [{ id: module, elements: [el] }], save_version: version, ...extra });
    const color = await put(hero, { id: 2, type: 'text', style: { color: '#FF0000' } });
    expect(color.error).toBe(true); expect(color.data.error).toMatchObject({ code: 'GUARDRAIL_VIOLATION', status: 403, declined: [{ rule: 'off-palette', attempted: '#FF0000' }] });
    const banned = await put(hero, { id: 2, type: 'text', text: 'Guaranteed returns for you' });
    expect(banned.data.error.declined[0]).toMatchObject({ rule: 'prohibited-term' });
    const lock = await put(foot, { id: 1, type: 'text', text: 'No risk' });
    expect(lock.data.error).toMatchObject({ code: 'LOCKED_CONTENT', status: 403 });
    const stale = await put(hero, { id: 2, type: 'text', text: 'Older edit' }, { save_version: version - 1 });
    expect(stale.data.error).toMatchObject({ code: 'VERSION_CONFLICT', status: 409 }); expect(stale.text).toContain('Never retry by leaving out save_version');
    const rename = await tool('galley_update_email_settings', { emailId: id, name: 'Late', save_version: version - 1 }); expect(rename.data.error.code).toBe('VERSION_CONFLICT');
    const named = await tool('galley_update_email_settings', { emailId: id, name: 'Agent campaign 2', save_version: version }); expect(named.data.email.name).toBe('Agent campaign 2');
    version = named.data.email.save_version;
    const half = await tool('galley_update_email_content', { emailId: id, save_version: version, modules: [{ id: hero, elements: [{ id: 2, type: 'text', text: 'Review your plan before year end' }, { id: 4, type: 'button', text: 'x'.repeat(80) }] }] });
    expect(half).toMatchObject({ error: false, data: { status: 'partial', declined: [{ rule: 'max-chars' }] } }); expect(half.data.applied).toHaveLength(1);
    const weak = await s.connect((await s.signIn('marketer', 'libraries:read emails:read')).access);
    await expect(weak.tool('galley_update_email_settings', { emailId: id, name: 'No' })).rejects.toThrow(/scope/i);
    expect((await weak.tool('galley_read_email', { emailId: id, view: 'meta' })).data.email.name).toBe('Agent campaign 2');
    const seen = await weak.tool('galley_preview_email', { emailId: id }); expect(seen).toMatchObject({ error: false, images: [], data: { preview: { available: false, edit_url: `http://localhost:4700/emails/${id}` } } }); expect(seen.data.preview.reason).toContain('INSUFFICIENT_SCOPE');
    const viewer = await s.connect((await s.signIn('viewer')).access), role = await viewer.tool('galley_update_email_settings', { emailId: id, name: 'No' });
    expect(role.data.error).toMatchObject({ code: 'PERMISSION_DENIED', status: 403 });
    await reread();
  });
  it('5. applies the three-audience Segment Set and writes each audience', async () => {
    const sets = (await tool('galley_list_segment_sets', { libraryId: library.library.id })).data.segment_sets, set = sets.find((x: any) => x.name === 'Wealth Tiers');
    expect(set.segments.map((x: any) => x.fallback)).toEqual([false, false, true]);
    const hero = mod('hero_image').id, r = await tool('galley_apply_segment_set', { emailId: id, moduleInstanceId: hero, segmentSetId: set.id, save_version: version, segments: [{ segment: 'High Net Worth', elements: [{ elementInstanceId: 2, elementType: 'text', text: 'A private review of your full plan' }] }] });
    expect(r.data).toMatchObject({ status: 'ok' }); expect(r.data.segments.map((x: any) => [x.segmentName, x.written_elements])).toEqual([['High Net Worth', [2]], ['Mass Affluent', []], ['Standard', []]]);
    const two = await tool('galley_update_segment_content', { dynamicElementId: r.data.dynamicElementId, segmentId: r.data.segments[1].segmentId, save_version: r.data.email.save_version, elements: [{ elementInstanceId: 2, elementType: 'text', text: 'Compare your savings with your goals' }, { elementInstanceId: 4, elementType: 'button', text: 'y'.repeat(60) }] });
    expect(two.data).toMatchObject({ status: 'partial', declined: [{ rule: 'max-chars' }] });
    const hide = async (isHiddenSegment: boolean) => (await tool('galley_update_segment_content', { dynamicElementId: r.data.dynamicElementId, segmentId: 'Mass Affluent', isHiddenSegment })).data.segments[1].hidden; expect([await hide(true), await hide(false)]).toEqual([true, false]);
    await reread(); expect(plan.audiences.map((a: any) => a.label)).toHaveLength(3);
  });
  it('6. creates a linked translation, sees drift, and cannot change its structure', async () => {
    const l = await tool('galley_localize_email', { emailId: id, languages: ['de-DE'] }); translation = l.data.drafts[0].id;
    expect(l.data.drafts[0].language).toBe('de-DE');
    const hero = mod('hero_image').id, de = await tool('galley_update_email_content', { emailId: translation, modules: [{ id: hero, elements: [{ id: 4, type: 'button', text: 'Termin vereinbaren' }] }] }); expect(de.data.status).toBe('ok');
    const add = await tool('galley_add_email_module', { emailId: translation, moduleName: 'divider' }); expect(add.data.error.code).toBe('LOCKED_CONTENT');
    expect((await tool('galley_check_translation', { emailId: translation })).data).toMatchObject({ linked: true, in_sync: true });
    const src = await tool('galley_update_email_content', { emailId: id, save_version: version, modules: [{ id: hero, elements: [{ id: 3, type: 'text', text: 'Spend 45 minutes with an advisor.' }] }] }); expect(src.error).toBe(false);
    const drift = (await tool('galley_check_translation', { emailId: translation })).data;
    expect(drift.in_sync).toBe(false); expect(drift.changed_in_source).toEqual([expect.objectContaining({ moduleId: hero, elementId: 3 })]); expect(drift.untranslated.some((u: any) => u.elementId === 4 && u.moduleId === hero)).toBe(false);
    await reread();
  });
  it('7. checks quality on every audience, fixes what it finds and checks again', async () => {
    const hero = mod('hero_image').id, bad = await tool('galley_update_email_content', { emailId: id, save_version: version, modules: [{ id: hero, elements: [{ id: 4, type: 'button', text: 'Click here' }] }] });
    const q = (await tool('galley_run_quality_check', { emailId: id })).data;
    expect(q.passed).toBe(false); expect(q.audiences_checked).toHaveLength(3);
    const vague = q.errors.find((e: any) => e.rule === 'link-vague'); expect(vague).toMatchObject({ severity: 'block', wcag: '2.4.4', module_id: hero, element_id: 4 }); expect(vague.locationText).toContain('button in Hero with image');
    await tool('galley_update_email_content', { emailId: id, save_version: bad.data.email.save_version, modules: [{ id: vague.module_id, elements: [{ id: vague.element_id, type: 'button', text: 'Book your planning review' }] }] });
    expect((await tool('galley_run_quality_check', { emailId: id })).data).toMatchObject({ passed: true, errors: [] });
  });
  it('8. renders it and returns the edit link', async () => {
    const r = (await tool('galley_render_test', { emailId: id, profiles: ['outlook-classic', 'gmail-android-dark'] })).data;
    expect(r.status).toBe('done'); expect(r.shots).toHaveLength(6); expect(r.note).toMatch(/simulation/i);
    const png = Buffer.from(await (await fetch(r.shots[0].image_url)).arrayBuffer()); expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect((await tool('galley_get_render', { render_id: r.render_id })).data.shots).toHaveLength(6);
    const p = await tool('galley_preview_email', { emailId: id }); expect(p.images).toHaveLength(3); expect(p.data.email.edit_url).toBe(`http://localhost:4700/emails/${id}`);
    expect((await tool('galley_render_test', { emailId: id, profiles: ['nope'] })).data.error.details.profiles).toContain('outlook-classic');
  });
  it('9. cannot release anything', async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(27);
    const RELEASE = /\b(sends?|deploys?|publish(es)?|schedules?|approves?|launch(es)?|release|releases)\b/i, NAME = /send|deploy|publish|schedul|approv|recipient|(^|_)review|release|launch|export/i;
    // Reading by status is allowed. So is "send" when it means passing an argument to the tool.
    const READS = new Set(['galley_list_emails:in_review', 'galley_list_emails:approved', 'galley_list_emails:deployed']);
    const walk = (x: any, seen: { names: string[]; values: string[]; prose: string[] }, properties = false) => {
      if (!x || typeof x !== 'object') return seen;
      for (const [k, v] of Object.entries<any>(x)) { if (properties) seen.names.push(k); else if (k === 'enum') seen.values.push(...v.map(String)); else if (k === 'const') seen.values.push(String(v)); else if (k === 'description') seen.prose.push(v); walk(v, seen, !properties && k === 'properties'); }
      return seen;
    };
    for (const t of tools) {
      const all = walk(t.inputSchema, { names: [], values: [], prose: [t.description!, t.title!] });
      expect(t.name).toMatch(/^galley_[a-z_]+$/);
      for (const n of [t.name, ...all.names]) expect(n).not.toMatch(NAME);
      for (const v of all.values) if (!READS.has(`${t.name}:${v}`)) expect(`${t.name}:${v}`).not.toMatch(NAME);
      for (const p of all.prose) expect(p.replace(/\bsend (it when you have one|all of that audience's elements|variation alone|module_id)/gi, '').replace('before a person can release the email', '')).not.toMatch(RELEASE);
    }
    expect(tools.find((t) => t.name === 'galley_preview_email')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    const asToken = async (path: string, body: object, bearer: string) => { const r = await fetch(s.api + path, { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, ((await r.json()) as any).error.code]; };
    const { access: direct } = await s.signIn('marketer', undefined, s.api), e = `/v1/emails/${id}`;
    for (const [path, body] of [[`${e}/deploy`, { connection_id: s.w.seeded.connections.sfmc }], [`${e}/review`, { save_version: 1 }], [`${e}/review/decision`, { decision: 'approved', content_hash: 'x' }]] as const) {
      expect(await asToken(path, body, token)).toEqual([401, 'UNAUTHENTICATED']);
      expect(await asToken(path, body, direct)).toEqual([403, 'INSUFFICIENT_SCOPE']);
    }
    const trail = (await (await s.w.as('legal'))('GET', `/v1/audit?target_id=${id}`)).body.data;
    expect(trail.every((x: any) => x.via === 'agent: Test assistant')).toBe(true); expect(trail.some((x: any) => x.action === 'guardrail.declined')).toBe(true);
  });
});

describe('other tools', () => {
  it('settings: a disabled field refuses the whole call', async () => {
    const lib = s.w.seeded.libraries.retail_banking, admin = await s.w.as('admin'), cfg = (await admin('GET', `/v1/libraries/${lib}`)).body.data.config;
    await admin('PATCH', `/v1/libraries/${lib}/config`, { settings: { ...cfg.settings, title: { enabled: false, maxChars: 80 } } });
    const made = await tool('galley_create_email', { library_key: 'retail_banking', name: 'Shell', modules: ['notice'] }), id = made.data.email.id;
    expect(made.data.modules.map((m: any) => m.key)).toEqual(['header_simple', 'notice', 'footer_retail']);
    const r = await tool('galley_update_email_settings', { emailId: id, name: 'Renamed', subject_line: 'Hello', title: 'T' });
    expect(r.data.error).toMatchObject({ code: 'FIELD_NOT_ENABLED', status: 422 });
    const meta = (await tool('galley_read_email', { emailId: id, view: 'meta' })).data.email; expect([meta.name, meta.settings.subject_line]).toEqual(['Shell', '']);
    const raw = (await tool('galley_read_email', { emailId: id, view: 'raw' })); expect(raw.text).not.toContain('<table'); expect(raw.text).toContain('"variables"');
  });
  it('variation modes: whole email or per module, never the wrong one', async () => {
    const make = async (library_key: string, modules: string[], extra = {}) => (await tool('galley_create_email', { library_key, name: 'V', modules, ...extra })).data;
    expect((await make('retail_banking', ['hero_image', 'hero_image'])).status).toBe('needs_confirmation');
    const all = await make('retail_banking', ['hero_image', 'hero_image'], { confirmed_repeated_modules: true }), each = await make('wealth_management', ['hero_image', 'cta_band']);
    expect((await tool('galley_apply_email_variation', { emailId: all.email.id, variation: 'Night' })).data.applied).toEqual(['variation Night']);
    expect((await tool('galley_apply_email_variation', { emailId: all.email.id, variation: 'Night', module_id: 2 })).data.error.code).toBe('VALIDATION');
    expect((await tool('galley_apply_email_variation', { emailId: each.email.id, variation: 'Night' })).data.error.code).toBe('VALIDATION');
    expect((await tool('galley_apply_email_variation', { emailId: each.email.id, assignments: [{ module_id: 2, variation: 'sky' }, { module_id: 3, variation: 'night' }] })).data.applied).toHaveLength(2);
  });
  it('every tool that edits refuses a stale save_version', async () => {
    const id = (await tool('galley_create_email', { library_key: 'wealth_management', name: 'Stale', modules: ['hero_image'] })).data.email.id, set = (await tool('galley_list_segment_sets', { libraryId: 'wealth_management' })).data.segment_sets[0].id;
    const dyn = (await tool('galley_apply_segment_set', { emailId: id, moduleInstanceId: 2, segmentSetId: set })).data, v = dyn.email.save_version - 1, el = { id: 2, type: 'text', text: 'Hi' };
    for (const [name, args] of [['update_email_content', { modules: [{ id: 2, elements: [el] }] }], ['update_email_settings', { subject_line: 'x' }], ['add_email_module', { moduleName: 'divider' }], ['delete_email_module', { moduleId: 2, removing: 'module' }], ['apply_email_variation', { variation: 'night', module_id: 2 }], ['apply_segment_set', { moduleInstanceId: 2, segmentSetId: set }]] as const)
      expect([name, (await tool(`galley_${name}`, { emailId: id, save_version: v, ...args })).data.error?.code]).toEqual([name, 'VERSION_CONFLICT']);
    expect((await tool('galley_update_segment_content', { dynamicElementId: dyn.dynamicElementId, segmentId: 'Standard', isHiddenSegment: true, save_version: v })).data.error.code).toBe('VERSION_CONFLICT');
    expect((await tool('galley_read_email', { emailId: id, view: 'meta' })).data.email.save_version).toBe(v + 1);
  });
  it('removing an element that can be hidden offers that instead', async () => {
    const id = (await tool('galley_create_email', { library_key: 'wealth_management', name: 'Hide', modules: ['hero_image'] })).data.email.id;
    // No demo module has an element that can be hidden, so an admin's choice is set here directly.
    await s.w.pool.query(`update emails set doc = jsonb_set(doc, '{modules,1,rows,0,columns,0,elements,2,guardrails,hideable}', 'true') where id = $1`, [id]);
    expect((await tool('galley_read_email', { emailId: id })).data.modules[1].rows[0].columns[0].elements[2]).toMatchObject({ id: 3, visibility: 'visible' });
    expect((await tool('galley_delete_email_module', { emailId: id, moduleId: 2, elementId: 3, removing: 'element' })).data.status).toBe('hide_instead');
    const hide = (element: number) => tool('galley_update_email_content', { emailId: id, modules: [{ id: 2, elements: [{ id: element, type: 'text', visibility: 'hidden' }] }] });
    expect((await hide(3)).data.status).toBe('ok'); expect((await hide(2)).data.error.declined[0].rule).toBe('not-hideable');
  });
  it('images: gallery, upload link, and private addresses refused', async () => {
    const g = (await tool('galley_list_gallery_images', { name: 'horizon' })).data; expect(g.images).toHaveLength(1);
    const id = s.w.seeded.emails.review!, start = (await tool('galley_image_upload_session', { action: 'start', email_id: id, labels: ['Hero'], mode: 'script' })).data; expect(start.command).toBe(`curl -fsS -F 'file0=@/path/to/image-1.png' '${start.upload_url}'`);
    const check = () => tool('galley_image_upload_session', { action: 'check', email_id: id, upload_id: start.upload_id }); expect((await check()).data.status).toBe('waiting');
    const form = new FormData(); form.append('file0', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')]), 'dot.png');
    expect((await fetch(start.upload_url, { method: 'POST', body: form })).status).toBe(200);
    const done = (await check()).data; expect(done).toMatchObject({ status: 'done', images: [{ width: 1 }] });
    const set = async (source_url: string) => tool('galley_update_email_content', { emailId: id, modules: [{ id: 2, elements: [{ id: 1, type: 'image', imageContent: { source_url, alt: 'A dot' } }] }] });
    expect((await set(done.images[0].url)).data.status).toBe('ok'); expect((await set(g.images[0].url)).data.status).toBe('ok');
    const local = await tool('galley_upload_images', { email_id: id, urls: ['https://127.0.0.1/a.png'] }); expect(local.data.error.failed[0].reason).toContain('cannot be reached');
    expect((await set('https://127.0.0.1/a.png')).data).toMatchObject({ status: 'partial', missing_images: [{ where: 'https://127.0.0.1/a.png' }] });
  });
  it('copy: a deployed email is copied, not edited', async () => {
    const id = s.w.seeded.emails.deposit!, no = await tool('galley_update_email_content', { emailId: id, modules: [{ id: 2, elements: [{ id: 2, type: 'text', text: 'Hi' }] }] });
    expect(no.data.error.code).toBe('INVALID_STATE');
    const c = await tool('galley_copy_email', { emailId: id, name: 'Deposit v2' }); expect(c.data.email).toMatchObject({ name: 'Deposit v2', status: 'draft' }); expect(c.data.email.id).not.toBe(id);
    expect((await tool('galley_list_emails', { types: ['deployed'], tags: ['service', 'nope'] })).data.emails.map((e: any) => e.name)).toEqual(['Mobile deposit limits']);
    expect((await tool('galley_list_emails', { has_been_uploaded: 1, fields: 'name' })).data.emails).toEqual([{ id, name: 'Mobile deposit limits' }]);
    expect((await tool('galley_list_emails', { tags: ['service', 'nope'], tags_match_criteria: 'all' })).data.total).toBe(0);
  });
  it('employee signatures stay out of reach', async () => {
    await addSignatureSamples(s.w.d); const { id } = (await (await s.w.as('brand'))('GET', '/v1/signatures')).body.data[0], me = await s.connect((await s.signIn('brand')).access);
    const lib = (await me.tool('galley_get_libraries', { library_key: 'retail_banking' })).data; expect(lib.templates.some((x: any) => x.channel === 'signature')).toBe(false); expect(lib.modules.some((m: any) => m.key.startsWith('sig_'))).toBe(false);
    expect((await me.tool('galley_list_emails', { page_size: 30 })).data.emails.some((e: any) => e.channel === 'signature')).toBe(false);
    for (const [name, args] of [['galley_read_email', { emailId: id }], ['galley_copy_email', { emailId: id, name: 'Copy' }], ['galley_update_email_settings', { emailId: id, name: 'Mine' }]] as const) expect([name, (await me.tool(name, args)).data.error.code]).toEqual([name, 'PERMISSION_DENIED']);
  });
  it('a person limited to one library sees nothing else', async () => {
    const r = await s.connect((await s.signIn('retail')).access);
    expect((await r.tool('galley_get_libraries')).data.libraries.map((l: any) => l.key)).toEqual(['retail_banking']);
    expect((await r.tool('galley_read_email', { emailId: s.w.seeded.emails.review })).data.error.code).toBe('NOT_FOUND');
  });
});
