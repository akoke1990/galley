import { runInNewContext } from 'node:vm';
import { and, eq } from 'drizzle-orm';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addSignatureSamples } from '../src/db/demo-signatures.js';
import { t } from '../src/db/index.js';
import { OutlookService } from '../src/services/outlook.js';
import { fingerprint } from '../src/services/rollouts.js';
import { localImages, matches } from '../src/services/signatures.js';
import type { Person } from '../src/services/people-plan.js';
import { world, type Call, type World } from './helpers.js';

let w: World, admin: Call, brand: Call, marketer: Call, viewer: Call, legal: Call, sig = '', gmail = '', hr = '';
const all = async (q = '') => (await brand('GET', `/v1/people?page_size=200${q}`)).body, find = async (email: string) => ((await all()).data as any[]).find((p) => p.email === `${email}@acme.example`);
const box = async (path: string, body?: unknown) => { const r = await fetch(`${w.sandbox}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return r.json() as Promise<any>; };
const mailbox = async (email: string) => ((await box('/_state/gmail')).items as any[]).map((x) => (Array.isArray(x) ? x[1] : x)).find((x) => x.sendAsEmail === `${email}@acme.example`)?.signature as string | undefined;
const settled = async (id: string) => { for (let i = 0; i < 400; i++) { const r = (await brand('GET', `/v1/signatures/rollouts/${id}`)).body.data; if (r.status === 'done') return r; await new Promise((ok) => setTimeout(ok, 25)); } throw new Error('The rollout did not finish.'); };
const roll = async (audience: string) => { const r = await brand('POST', '/v1/signatures/rollouts', { connection_id: gmail, audience }); expect(r.status, JSON.stringify(r.body)).toBe(202); return settled(r.body.data.id); };
const states = async () => Object.fromEntries(((await brand('GET', `/v1/signatures/mailboxes?connection_id=${gmail}`)).body.data as any[]).map((x) => [x.email.split('@')[0], x]));

beforeAll(async () => {
  w = await world(); const r = await addSignatureSamples(w.d); expect(r).toMatchObject({ added: true, approved: true }); sig = r.signatureId!;
  [admin, brand, marketer, viewer, legal] = await Promise.all(['admin', 'brand', 'marketer', 'viewer', 'legal'].map((u) => w.as(u))) as [Call, Call, Call, Call, Call];
  const c = (await brand('GET', '/v1/connections')).body.data as any[]; gmail = c.find((x) => x.provider === 'gmail').id; hr = c.find((x) => x.provider === 'bamboohr').id;
});
afterAll(async () => { await w?.close(); });

describe('samples for a demo that already exists', () => {
  it('adds them once, approved by three people, and never again', async () => {
    const before = await w.pool.query('select (select count(*) from employees) e, (select count(*) from modules) m, (select count(*) from emails) d, (select count(*) from connections) c, (select count(*) from templates) p');
    expect(await addSignatureSamples(w.d)).toEqual({ added: false });
    expect((await w.pool.query('select (select count(*) from employees) e, (select count(*) from modules) m, (select count(*) from emails) d, (select count(*) from connections) c, (select count(*) from templates) p')).rows).toEqual(before.rows);
    const e = (await brand('GET', `/v1/emails/${sig}`)).body.data; expect(e.status).toBe('approved'); expect(e.channel).toBe('signature'); expect(new Set(e.review.stages.map((s: any) => s.decidedBy)).size).toBe(3); expect(e.edit_url).toContain('/signatures/');
  });
  it('leaves alone what someone made before the samples came, and does not bring back what they deleted', async () => {
    const o = await world(); try {
      const tenantId = o.seeded.tenantId, own = { ...(await o.d.db.select().from(t.modules).limit(1))[0]!.def, key: 'sig_legal', name: 'Our own legal text' };
      await o.d.db.insert(t.modules).values({ tenantId, key: 'sig_legal', version: 1, status: 'published', def: own, createdBy: 'x' }); await o.d.db.insert(t.employees).values({ tenantId, email: 'mine@acme.example', sources: {} });
      expect(await addSignatureSamples(o.d)).toEqual({ added: true, approved: false });
      expect((await o.d.db.select().from(t.modules).where(eq(t.modules.key, 'sig_legal'))).map((m) => m.def.name)).toEqual(['Our own legal text']); expect((await o.d.db.select().from(t.employees)).map((e) => e.email)).toEqual(['mine@acme.example']);
      await o.d.db.delete(t.employees); expect(await addSignatureSamples(o.d)).toEqual({ added: false }); expect(await o.d.db.select().from(t.employees)).toEqual([]);
    } finally { await o.close(); }
  });
});

describe('people', () => {
  it('are not accounts and take no seat', async () => { const users = (await admin('GET', '/v1/users')).body.data as any[]; expect(users).toHaveLength(8); expect(users.some((u) => u.email.startsWith('amara'))).toBe(false); expect((await w.anon('POST', '/v1/auth/login', { email: 'amara.osei@acme.example', password: 'galley-demo' })).status).toBe(401); });
  it('are managed by brand admins and super admins only, and never by a connected assistant', async () => {
    for (const c of [marketer, viewer, legal]) { expect((await c('GET', '/v1/people')).status).toBe(403); expect((await c('PUT', '/v1/signatures/rules', { rules: [] })).status).toBe(403); expect((await c('POST', '/v1/signatures/rollouts', { connection_id: gmail, audience: 'pilot' })).status).toBe(403); }
    expect((await w.anon('GET', '/v1/people')).status).toBe(401);
    const robot = { ...w.seeded.actors.brand!, via: 'agent' as const, scopes: ['emails:write', 'emails:read'] as never[] }; await expect(w.s.rollouts.start(robot, gmail, 'pilot')).rejects.toThrow(); await expect(w.s.signatures.copyFor(robot, 'x')).rejects.toThrow(); await expect(w.s.employees.links(robot, ['x'])).rejects.toThrow();
  });
  it('shows what a file would change, then does exactly that', async () => {
    const csv = 'Email,Full name,Job title,Salary,Date of birth,Status\nleo.tan@acme.example,Leo Tan,Client Service Lead,90000,1990-01-01,\nnew.person@acme.example,New Person,Analyst,1,2,active\nnot-an-address,Nobody,,,,\nleo.tan@acme.example,Twice,,,,';
    const p = (await brand('POST', '/v1/people/imports/csv', { csv })).body.data; expect(p.ignored).toEqual(['Salary', 'Date of birth']);
    expect(p.changes.map((c: any) => [c.kind, c.email])).toEqual([['update', 'leo.tan@acme.example'], ['new', 'new.person@acme.example'], ['problem', 'not-an-address'], ['problem', 'leo.tan@acme.example']]);
    expect(p.changes[0].fields).toEqual([{ field: 'title', from: 'Client Service Associate', to: 'Client Service Lead' }]); expect((await find('leo.tan')).facts.title).toBe('Client Service Associate');
    expect((await brand('POST', `/v1/people/imports/${p.id}/apply`)).body.data).toMatchObject({ new: 1, update: 1, problem: 2 });
    expect((await find('leo.tan')).facts.title).toBe('Client Service Lead'); expect((await brand('POST', `/v1/people/imports/${p.id}/apply`)).status).toBe(404);
    expect((await w.pool.query("select sources::text || edits::text x from employees")).rows.map((r) => r.x).join()).not.toMatch(/90000|1990-01-01/);
  });
  it('refuses a preview that no longer holds', async () => {
    const p = (await brand('POST', '/v1/people/imports/csv', { csv: 'Email,Name,Title\nnew.person@acme.example,New Person,Boss' })).body.data; await brand('DELETE', `/v1/people/${(await find('new.person')).id}`);
    expect((await brand('POST', `/v1/people/imports/${p.id}/apply`)).status).toBe(409);
  });
  it('reads HR, asks for work details only, and treats leavers and disappearances differently', async () => {
    const p = (await brand('POST', '/v1/people/imports/hr', { connection_id: hr })).body.data, kinds = Object.fromEntries(p.changes.map((c: any) => [c.email || c.name, c.kind]));
    expect(kinds['ingrid.solheim@acme.example']).toBe('new'); expect(kinds['marguerite.dubois@acme.example']).toBe('update'); expect(kinds['rafael.ortega@acme.example']).toBeUndefined(); expect(Object.values(kinds)).toContain('problem');
    await brand('POST', `/v1/people/imports/${p.id}/apply`); expect((await find('marguerite.dubois')).facts.title).toBe('Branch Manager');
    const asked = ((await box('/_state/bamboohr')).requests as { fields: string[] }[]).flatMap((r) => r.fields); expect(asked.length).toBeGreaterThan(0); for (const f of asked) expect(f).not.toMatch(/pay|birth|ssn|national|home|addressLine|^(city|country|state)$/i);
    const stored = (await w.pool.query('select sources::text x from employees')).rows.map((r) => r.x).join(); for (const secret of ['91000', '1984-05-17', 'Private Lane', 'Hometown', 'private@home', '000-00-0000']) expect(stored).not.toContain(secret);
    await box('/bamboohr/_person', { employeeId: '111', status: 'Inactive' }); await box('/bamboohr/_remove', { employeeId: '109' });
    const q = (await brand('POST', '/v1/people/imports/hr', { connection_id: hr })).body.data, k2 = Object.fromEntries(q.changes.map((c: any) => [c.email, c.kind])); expect(k2['wren.abernathy@acme.example']).toBe('left'); expect(k2['ingrid.solheim@acme.example']).toBe('missing');
    await brand('POST', `/v1/people/imports/${q.id}/apply`); expect((await all('&show=left')).data.map((x: any) => x.email)).toContain('wren.abernathy@acme.example'); expect((await find('ingrid.solheim')).missing_from_source).toBe(true);
  });
  it('keeps a correction through the next sync, and gives the detail back when it is cleared', async () => {
    const id = (await find('marguerite.dubois')).id; await brand('PATCH', `/v1/people/${id}`, { edits: { title: 'Head of Branch' } });
    const p = (await brand('POST', '/v1/people/imports/hr', { connection_id: hr })).body.data; await brand('POST', `/v1/people/imports/${p.id}/apply`); expect(await find('marguerite.dubois')).toMatchObject({ facts: { title: 'Head of Branch' }, from: { title: 'admin' } });
    await brand('PATCH', `/v1/people/${id}`, { edits: { title: null } }); expect((await find('marguerite.dubois')).facts.title).toBe('Branch Manager');
    expect((await brand('PATCH', `/v1/people/${id}`, { edits: { pronouns: 'she/her' } })).status).toBe(403); expect((await brand('PATCH', `/v1/people/${id}`, { edits: { booking: 'javascript:alert(1)' } })).status).toBe(422); expect((await brand('PATCH', `/v1/people/${id}`, { edits: { email: 'x@y.example' } })).status).toBe(422);
  });
  it('writes no names or details to the audit log', async () => { const log = (await w.pool.query("select data::text x, target_id from audit_log where action like 'person%' or action like 'people%'")).rows.map((r) => r.x).join(); expect(log.length).toBeGreaterThan(50); expect(log).not.toMatch(/Amara|Leo|Tan|@acme|555|Branch Manager/); });
  it('follows the company directory, which sends work details with each account', async () => {
    await w.s.employees.fromDirectory(w.d.db as never, { tenantId: w.seeded.tenantId, userId: 'scim', name: 'Directory', via: 'service', clientName: 'scim' } as never, { id: 'u1', email: 'dir@acme.example', name: 'Dir Person', active: true, work: { title: 'Clerk', department: 'Ops', phone: '', mobile: '', office: 'Boston', address: '', country: '' } });
    expect(await find('dir')).toMatchObject({ facts: { title: 'Clerk', address: '100 Harbor Street, Boston, MA 02110' }, country: 'US', from: { title: 'scim' } });
  });
});

describe('a person’s own page', () => {
  it('opens with a secret link, allows only what the admin allowed, and closes', async () => {
    const id = (await find('leo.tan')).id, [l] = (await brand('POST', '/v1/people/links', { ids: [id] })).body.data, token = l.url.split('#')[1]; expect(l.url).toMatch(/\/my-signature#sig_/);
    const p = (await w.anon('POST', '/v1/my-signature', { token })).body.data; expect(p).toMatchObject({ name: 'Leo Tan', company: 'Acme Global Financial', may_edit: ['pronouns', 'mobile', 'booking', 'linkedin', 'photo'], signature: null });
    expect((await w.anon('PATCH', '/v1/my-signature', { token, edits: { pronouns: 'he/him', booking: 'acme.example/leo' } })).body.data.facts).toMatchObject({ pronouns: 'he/him', booking: 'https://acme.example/leo' });
    expect((await w.anon('PATCH', '/v1/my-signature', { token, edits: { title: 'CEO' } })).status).toBe(403); expect((await w.anon('POST', '/v1/my-signature', { token: 'sig_'.padEnd(40, 'x') })).status).toBe(404);
    expect((await w.token(token)('GET', '/v1/emails')).status).toBe(401);
    const [n] = (await brand('POST', '/v1/people/links', { ids: [id] })).body.data; expect((await w.anon('POST', '/v1/my-signature', { token })).status).toBe(404); await brand('DELETE', `/v1/people/${id}/link`); expect((await w.anon('POST', '/v1/my-signature', { token: n.url.split('#')[1] })).status).toBe(404);
    expect((await w.pool.query('select count(*)::int n from audit_log where strpos(data::text, $1) > 0', [token])).rows[0].n).toBe(0);
  });
});

describe('who gets which signature', () => {
  const p = (o: Partial<Person['facts']>, country = '', groups: string[] = []) => ({ facts: o, country, groups } as Person);
  it('needs every filled-in list to match, and any entry within one', () => {
    expect(matches({}, p({}))).toBe(true); expect(matches({ offices: ['Boston', 'London'] }, p({ office: 'london' }))).toBe(true); expect(matches({ offices: ['Boston'], countries: ['US'] }, p({ office: 'Boston' }, 'CA'))).toBe(false); expect(matches({ groups: ['Sales'] }, p({}, '', ['sales']))).toBe(true); expect(matches({ departments: ['Risk'] }, p({}))).toBe(false);
  });
  it('lets the first match win, tries rules without saving, and names the gaps', async () => {
    const other = (await brand('POST', '/v1/emails', { name: 'Short one', library_id: w.seeded.libraries.wealth_management, modules: ['sig_plain', 'sig_legal'], channel: 'signature' })).body.data.email.id;
    const r = (await brand('POST', '/v1/signatures/rules/try', { rules: [{ signature_id: other, match: { departments: ['Investments'] } }, { signature_id: sig, match: { countries: ['GB', 'US'] } }] })).body.data, of = (n: string) => r.people.find((x: any) => x.name === n);
    expect(of('Hana Kimura').signature.id).toBe(other); expect(of('Priyanka Raghunathan-Whitcombe').signature.id).toBe(sig); expect(of('Marguerite Dubois').signature).toBeNull(); expect(of('Leo Tan').missing).toEqual(['phone']);
    expect((await brand('GET', '/v1/signatures/rules')).body.data).toHaveLength(1); expect((await all('&show=unassigned')).data.map((x: any) => x.email)).toContain('marguerite.dubois@acme.example');
    expect((await brand('PUT', '/v1/signatures/rules', { rules: [{ signature_id: 'nope', match: {} }] })).status).toBe(404);
  });
  it('previews the design with real people, for anyone who builds or reviews', async () => {
    const r = await marketer('GET', `/v1/signatures/${sig}/people`), amara = r.body.data.people.find((x: any) => x.name === 'Amara Osei'); expect(r.status).toBe(200); expect(amara).toMatchObject({ assigned: true, missing: [] }); expect(amara.html).toContain('Senior Wealth Advisor'); expect(amara.html).toContain('Investing involves risk');
    const felix = r.body.data.people.find((x: any) => x.name === 'Felix Brandt'); expect(felix.html).toContain('Geldanlagen'); expect(felix.html).not.toContain('Investing involves risk'); expect(felix.text).not.toMatch(/\|\s*$/m); expect(r.body.data.people[0].assigned).toBe(true);
    expect((await viewer('GET', `/v1/signatures/${sig}/people`)).status).toBe(403);
    expect((await marketer('GET', `/v1/signatures/${sig}/people?day=2099-01-01`)).body.data.people[0].html).not.toContain('Year-end planning');
  });
});

describe('signatures beside campaigns', () => {
  it('stay out of the campaign list, email platforms, exports and AI', async () => {
    expect((await marketer('GET', '/v1/emails?page_size=100')).body.data.some((e: any) => e.channel === 'signature')).toBe(false); expect((await marketer('GET', '/v1/emails?channel=signature')).body.data.length).toBeGreaterThan(0);
    expect((await marketer('POST', `/v1/emails/${sig}/deploy`, { connection_id: w.seeded.connections.braze })).status).toBeGreaterThanOrEqual(400); expect((await marketer('GET', `/v1/emails/${sig}/export?format=html`)).body.error.message).toContain('one person at a time');
    expect((await marketer('POST', `/v1/emails/${sig}/ai/propose`, { instruction: 'Make it shorter please', save_version: (await marketer('GET', `/v1/emails/${sig}`)).body.data.save_version })).body.error.message).toContain('AI does not write signatures');
  });
});

describe('rolling out', () => {
  it('gives out approved designs only', async () => {
    const draft = (await brand('POST', '/v1/emails', { name: 'Unapproved', copy_of: sig })).body.data.email.id, keep = (await brand('GET', '/v1/signatures/rules')).body.data; await brand('PUT', '/v1/signatures/rules', { rules: [{ signature_id: draft, match: {} }] });
    const id = (await find('amara.osei')).id; expect((await brand('POST', `/v1/people/${id}/signature`)).status).toBe(409); const s = await brand('POST', '/v1/signatures/rollouts', { connection_id: gmail, audience: 'pilot' }); expect(s.status).toBe(409); expect(s.body.error.message).toContain('not approved');
    await brand('PUT', '/v1/signatures/rules', { rules: keep }); const c = (await brand('POST', `/v1/people/${id}/signature`)).body.data; expect(c.html).toMatch(/^<table/); expect(c.html).not.toContain('data-g-'); expect(c.text).toContain('Amara Osei');
  });
  it('makes everyone wait for the pilot group', async () => { const r = await brand('POST', '/v1/signatures/rollouts', { connection_id: gmail, audience: 'everyone' }); expect(r.status).toBe(409); expect(r.body.error.message).toContain('pilot group first'); expect((await brand('GET', '/v1/signatures/rollouts')).body.data).toEqual([]); });
  it('writes to the pilot group and says how it went for each person', async () => {
    const plan = (await brand('POST', '/v1/signatures/rollouts/plan', { connection_id: gmail, audience: 'pilot' })).body.data; expect(plan).toMatchObject({ people: 2, problems: [] });
    await box('/gmail/_edit', { email: 'amara.osei@acme.example', signature: '<div>My own old signature</div>' }); await box('/gmail/_block', { email: 'felix.brandt@acme.example', on: true });
    const r = await roll('pilot'); expect(r.results.map((x: any) => [x.person.name, x.status])).toEqual([['Felix Brandt', 'failed'], ['Amara Osei', 'done']]); expect(await mailbox('amara.osei')).toContain('Senior Wealth Advisor'); expect(await mailbox('leo.tan')).toBeUndefined();
    await box('/gmail/_block', { email: 'felix.brandt@acme.example', on: false }); expect((await brand('POST', `/v1/signatures/rollouts/${r.id}/retry`)).status).toBe(200); expect((await settled(r.id)).results.every((x: any) => x.status === 'done')).toBe(true); expect((await brand('POST', `/v1/signatures/rollouts/${r.id}/retry`)).status).toBe(409);
  });
  it('is not fooled by the way the mail service rewrites HTML', async () => {
    expect((await states())['amara.osei'].state).toBe('current'); const c = await brand('POST', '/v1/signatures/check', { connection_id: gmail }); await settled(c.body.data.id); expect((await states())['amara.osei'].state).toBe('current');
    await box('/gmail/_edit', { email: 'amara.osei@acme.example', signature: '<div>Something else</div>' }); await settled((await brand('POST', '/v1/signatures/check', { connection_id: gmail })).body.data.id); expect((await states())['amara.osei'].state).toBe('changed'); expect((await states())['felix.brandt'].state).toBe('current');
    expect(fingerprint('<div dir="ltr"><b>A</b> <a href="https://x.example">L</a></div>')).toBe(fingerprint('<table><tr><td>A&nbsp;<a href="https://x.example/">L</a></td></tr></table>')); expect(fingerprint('<a href="https://x.example">L</a>')).not.toBe(fingerprint('<a href="https://y.example">L</a>'));
  });
  it('keeps the very first signature through later rollouts, encrypted, and puts it back', async () => {
    const r = await roll('everyone'); expect(r.results.filter((x: any) => x.status === 'done').length).toBeGreaterThan(3); await roll('pilot');
    const rows = (await w.pool.query('select original from signature_mailboxes where original is not null')).rows; expect(rows.length).toBeGreaterThan(3); expect(rows.map((x) => x.original).join()).not.toContain('old signature');
    const id = (await find('amara.osei')).id; await settled((await brand('POST', '/v1/signatures/restore', { connection_id: gmail, people: [id] })).body.data.id); expect(await mailbox('amara.osei')).toContain('My own old signature'); expect((await states())['amara.osei']).toMatchObject({ state: 'restored', restorable: false });
  });
  it('restores someone who has left, and never writes a new signature for them', async () => {
    const id = (await find('gabriel.nwosu')).id; await brand('PATCH', `/v1/people/${id}`, { left: true }); expect((await states())['gabriel.nwosu']).toMatchObject({ left: true, restorable: true });
    expect((await roll('everyone')).results.some((x: any) => x.person.id === id)).toBe(false); const r = await settled((await brand('POST', '/v1/signatures/restore', { connection_id: gmail, people: [id] })).body.data.id); expect(r.results[0].status).toBe('done');
  });
  it('names mailboxes with old details or an ended banner', async () => {
    const id = (await find('leo.tan')).id; expect((await states())['leo.tan'].state).toBe('current'); await brand('PATCH', `/v1/people/${id}`, { edits: { title: 'Team Lead' } }); expect((await states())['leo.tan'].state).toBe('details'); await brand('PATCH', `/v1/people/${id}`, { edits: { title: null } });
    const [r] = await w.d.db.select().from(t.signatureReleases).where(eq(t.signatureReleases.emailId, sig)), doc = structuredClone(r!.doc), b = doc.modules.find((m) => m.when?.to)!; const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10); b.when = { from: day(-9), to: day(-1) };
    await w.d.db.update(t.signatureReleases).set({ doc }).where(eq(t.signatureReleases.id, r!.id)); await w.d.db.update(t.signatureMailboxes).set({ appliedAt: new Date(Date.now() - 3 * 864e5) }).where(eq(t.signatureMailboxes.employeeId, id)); expect((await states())['leo.tan'].state).toBe('dates');
    await w.d.db.update(t.signatureReleases).set({ doc: r!.doc }).where(eq(t.signatureReleases.id, r!.id));
  });
  it('refuses pictures from this computer for every real mail service, whatever the connection claims', async () => {
    const [c] = await w.d.db.select().from(t.connections).where(eq(t.connections.id, gmail)), set = (v: object) => w.d.db.update(t.connections).set(v).where(eq(t.connections.id, gmail)), plan = async () => (await brand('POST', '/v1/signatures/rollouts/plan', { connection_id: gmail, audience: 'pilot' })).body.data.problems.join();
    expect(await plan()).toBe(''); await set({ sandbox: false }); expect(await plan()).toContain('would not load'); await set({ sandbox: true, baseUrl: 'https://gmail.googleapis.com' }); expect(await plan()).toContain('would not load'); await set({ sandbox: c!.sandbox, baseUrl: c!.baseUrl });
    for (const u of ['http://localhost:4710', 'https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://galley.local', 'https://intranet', 'http://galley.example']) expect(localImages('', u), u).toBe(true);
    expect(localImages('<img alt="" src="https://img.acme.example/a.png">', 'https://galley.example')).toBe(false); expect(localImages('<img alt="" src="http://localhost/a.png">', 'https://galley.example')).toBe(true);
  });
  it('stops when the person who started it loses the role', async () => {
    const [r] = await w.d.db.insert(t.signatureRollouts).values({ tenantId: w.seeded.tenantId, connectionId: gmail, audience: 'pilot', createdBy: w.seeded.actors.marketer!.userId }).returning(), id = (await find('felix.brandt')).id; await w.d.db.insert(t.signatureResults).values({ rolloutId: r!.id, employeeId: id, releaseId: (await w.d.db.select().from(t.signatureReleases))[0]!.id });
    await w.s.rollouts.process(r!.id); expect((await settled(r!.id)).results[0]).toMatchObject({ status: 'skipped' });
  });
  it('picks up a run that a stopped server left behind, without doing anyone twice', async () => {
    const release = (await w.d.db.select().from(t.signatureReleases).where(eq(t.signatureReleases.emailId, sig)))[0]!.id, [r] = await w.d.db.insert(t.signatureRollouts).values({ tenantId: w.seeded.tenantId, connectionId: gmail, audience: 'pilot', createdBy: w.seeded.actors.brand!.userId }).returning(), [a, f] = [(await find('amara.osei')).id, (await find('felix.brandt')).id];
    await w.d.db.insert(t.signatureResults).values([{ rolloutId: r!.id, employeeId: a, releaseId: release, status: 'working', updatedAt: new Date(Date.now() - 3600_000) }, { rolloutId: r!.id, employeeId: f, releaseId: release, status: 'done' }]); expect((await brand('POST', '/v1/signatures/rollouts', { connection_id: gmail, audience: 'pilot' })).status).toBe(409);
    const writes = async () => ((await box('/_state/gmail')).writes as any[]).filter((x) => x.email.startsWith('felix')).length, n = await writes(); await Promise.all([w.s.rollouts.process(r!.id), w.s.rollouts.process(r!.id)]); const done = await settled(r!.id); expect(done.results.map((x: any) => x.status)).toEqual(['done', 'done']); expect(await writes()).toBe(n);
  });
  it('keeps the saved original when the connection is made again', async () => {
    const before = (await w.d.db.select().from(t.signatureMailboxes)).filter((m) => m.original).length, old = (await admin('GET', '/v1/providers')).body.data.connections.find((x: any) => x.id === 'gmail'); expect(old.kind).toBe('mailbox'); expect(before).toBeGreaterThan(0);
    const [c] = await w.d.db.select().from(t.connections).where(eq(t.connections.id, gmail)); await admin('DELETE', `/v1/connections/${gmail}`); const [again] = await w.d.db.insert(t.connections).values({ tenantId: c!.tenantId, provider: 'gmail', name: 'Again', baseUrl: c!.baseUrl, authUrl: c!.authUrl, credentials: c!.credentials, settings: c!.settings, sandbox: true }).returning(); gmail = again!.id;
    expect((await states())['felix.brandt'].restorable).toBe(true);
  });
  it('erases a person and everything kept about them', async () => {
    const id = (await find('felix.brandt')).id; expect((await brand('DELETE', `/v1/people/${id}`)).status).toBe(200); expect(await w.d.db.select().from(t.signatureMailboxes).where(eq(t.signatureMailboxes.employeeId, id))).toEqual([]); expect(await w.d.db.select().from(t.signatureResults).where(eq(t.signatureResults.employeeId, id))).toEqual([]);
    expect(await w.d.db.select().from(t.assets).where(and(eq(t.assets.emailId, `person:${id}`)))).toEqual([]);
  });
});

describe('Outlook', () => {
  const directoryId = '11111111-2222-4333-8444-555555555555', clientId = '66666666-7777-4888-8999-aaaaaaaaaaaa', oid = 'bbbbbbbb-1111-4222-8333-cccccccccccc';
  it('gives a signature only to the person Microsoft vouches for', async () => {
    const good = await generateKeyPair('RS256'), bad = await generateKeyPair('RS256'), jwk = { ...(await exportJWK(good.publicKey)), kid: 'k', alg: 'RS256' }, o = new OutlookService(w.d, w.s.signatures, () => createLocalJWKSet({ keys: [jwk] }));
    const token = (c: Record<string, unknown> = {}, key = good.privateKey, exp = '5m') => new SignJWT({ aud: clientId, iss: `https://login.microsoftonline.com/${directoryId}/v2.0`, tid: directoryId, oid, scp: 'access_as_user', preferred_username: 'Amara.Osei@acme.example', ...c }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuedAt().setExpirationTime(exp).sign(key);
    await expect(o.signatureFor(await token())).rejects.toThrow('prove');
    expect((await brand('PATCH', '/v1/people/settings', { outlook: { directory_id: directoryId, client_id: clientId } })).status).toBe(403); expect((await admin('PATCH', '/v1/people/settings', { outlook: { directory_id: directoryId, client_id: clientId } })).body.data.outlook_ready).toBe(true);
    expect(await o.signatureFor(await token())).toBeNull(); // Nobody has released a version for Outlook.
    expect((await brand('PUT', `/v1/signatures/${sig}/outlook`, { on: true })).body.error.message).toContain('would not load'); await w.d.db.update(t.signatureReleases).set({ outlook: true }).where(eq(t.signatureReleases.emailId, sig));
    expect((await o.signatureFor(await token()))!.html).toContain('Amara Osei');
    for (const [why, x] of Object.entries({ 'another key': token({}, bad.privateKey), expired: token({}, good.privateKey, '-1h'), 'another app': token({ aud: '66666666-7777-4888-8999-bbbbbbbbbbbb' }), 'another directory': token({ tid: '11111111-2222-4333-8444-666666666666' }), 'another issuer': token({ iss: 'https://evil.example' }), 'no scope': token({ scp: 'other' }), nonsense: 'abc' })) await expect(o.signatureFor(await x), why).rejects.toThrow('prove');
    // The user name now belongs to someone else, whose account has another ID.
    expect(await o.signatureFor(await token({ oid: 'bbbbbbbb-1111-4222-8333-dddddddddddd' }))).toBeNull(); expect((await o.signatureFor(await token({ preferred_username: 'renamed@acme.example' })))!.html).toContain('Amara Osei');
    expect((await w.anon('GET', '/outlook/signature?email=amara.osei@acme.example')).status).toBe(401);
  });
  it('makes a manifest with the narrowest permission, and refuses one for a local address', async () => {
    expect((await admin('GET', '/v1/signatures/outlook/manifest')).status).toBe(409); expect((await brand('GET', '/v1/signatures/outlook/manifest')).status).toBe(403);
    const o = new OutlookService({ ...w.d, env: { ...w.d.env, API_URL: 'https://galley.acme-mail.com', WEB_URL: 'https://galley.acme-mail.com' } }, w.s.signatures), xml = await o.manifest(w.seeded.actors.admin!);
    expect(xml).toContain('<Permissions>ReadWriteItem</Permissions>'); expect(xml).toContain('Type="OnNewMessageCompose"'); expect(xml).toContain(`<Resource>api://galley.acme-mail.com/${clientId}</Resource>`); expect(xml).not.toContain('localhost'); expect(await o.manifest(w.seeded.actors.admin!)).toBe(xml);
    expect((await w.anon('GET', '/.well-known/microsoft-officeaddins-allowed.json')).body.allowed[0]).toMatch(/\/outlook\/run\.js$/); expect((await w.anon('GET', '/outlook/icon-80.png')).headers['content-type']).toBe('image/png');
  });
  it('always lets the person go on writing, and sends text to a plain-text message', async () => {
    const run = async (o: { status?: number; type?: string; noToken?: boolean }) => {
      const set: unknown[] = []; let completed = 0; const code = (await w.anon('GET', '/outlook/run.js')).raw.toString();
      const Office = { CoercionType: { Html: 'html', Text: 'text' }, actions: { associate: () => undefined }, context: { mailbox: { item: { disableClientSignatureAsync: (f: () => void) => f(), body: { getTypeAsync: (f: (r: object) => void) => f({ status: 'succeeded', value: o.type ?? 'html' }), setSignatureAsync: (v: string, x: { coercionType: string }, f: () => void) => { set.push([v, x.coercionType]); f(); } } } } } };
      const env: Record<string, any> = { Office, OfficeRuntime: { auth: { getAccessToken: () => (o.noToken ? Promise.reject(new Error('13001')) : Promise.resolve('t')) } }, fetch: async () => ({ status: o.status ?? 200, json: async () => ({ html: '<b>H</b>', text: 'T' }) }) };
      runInNewContext(code, env); env.onNewMessage({ completed: () => { completed++; } }); await new Promise((r) => setTimeout(r, 20)); return { set, completed };
    };
    expect(await run({})).toEqual({ set: [['<b>H</b>', 'html']], completed: 1 }); expect(await run({ type: 'text' })).toEqual({ set: [['T', 'text']], completed: 1 }); expect(await run({ status: 204 })).toEqual({ set: [], completed: 1 }); expect(await run({ status: 500 })).toEqual({ set: [], completed: 1 }); expect(await run({ noToken: true })).toEqual({ set: [], completed: 1 });
  });
});
