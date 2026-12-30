import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { parse } from 'acorn';
import { SANDBOX_ENTRA } from '@galley/connectors';
import { and, eq } from 'drizzle-orm';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addSignatureSamples } from '../src/db/demo-signatures.js';
import { t } from '../src/db/index.js';
import { OutlookService } from '../src/services/outlook.js';
import { fingerprint } from '../src/services/rollouts.js';
import { clientName, outlookScript, signInLibrary } from '../src/services/outlook-script.js';
import { localImages } from '../src/services/signatures.js';
import { countryCode, hasLeft, mailOf, matches, personOf, type Person } from '../src/services/people-plan.js';
import type { SourceRecord } from '../src/db/signatures.js';
import { world, type Call, type World } from './helpers.js';

let w: World, admin: Call, brand: Call, marketer: Call, viewer: Call, legal: Call, sig = '', gmail = '', hr = '', google = '', entra = '';
const all = async (q = '') => (await brand('GET', `/v1/people?page_size=200${q}`)).body, find = async (email: string) => ((await all()).data as any[]).find((p) => p.email === `${email}@acme.example`);
const box = async (path: string, body?: unknown) => { const r = await fetch(`${w.sandbox}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return r.json() as Promise<any>; };
const mailbox = async (email: string) => ((await box('/_state/gmail')).items as any[]).map((x) => (Array.isArray(x) ? x[1] : x)).find((x) => x.sendAsEmail === `${email}@acme.example`)?.signature as string | undefined;
const settled = async (id: string) => { for (let i = 0; i < 400; i++) { const r = (await brand('GET', `/v1/signatures/rollouts/${id}`)).body.data; if (r.status === 'done') return r; await new Promise((ok) => setTimeout(ok, 25)); } throw new Error('The rollout did not finish.'); };
const roll = async (audience: string) => { const r = await brand('POST', '/v1/signatures/rollouts', { audience }); expect(r.status, JSON.stringify(r.body)).toBe(202); return settled(r.body.data.id); };
const states = async () => Object.fromEntries(((await brand('GET', '/v1/signatures/status')).body.data as any[]).map((x) => [x.email.split('@')[0], x]));
const plan = async (audience: string) => (await brand('POST', '/v1/signatures/rollouts/plan', { audience })).body.data, reasons = (p: any) => (p.held as any[]).map((h) => h.reason).join(' ');
const oid = (n: string) => `5a4db0c5-0000-4000-9000-000000000${n}`, ask = async (n: string, claims = {}, client = 'OutlookWebApp/OfficeOnline') => w.anon('GET', `/outlook/${w.s.outlook.keyOf(w.seeded.tenantId)}/signature?with=${encodeURIComponent(client)}`, undefined, { authorization: `Bearer ${(await box('/entra/_user-token', { oid: oid(n), claims })).token}` });
const read = async (connection_id: string) => { const p = (await brand('POST', '/v1/people/imports/connection', { connection_id })).body.data; await brand('POST', `/v1/people/imports/${p.id}/apply`); return Object.fromEntries(p.changes.map((c: any) => [c.email.split('@')[0], c])); };

beforeAll(async () => {
  w = await world(); const r = await addSignatureSamples(w.d); expect(r).toMatchObject({ added: true, approved: true }); sig = r.signatureId!;
  [admin, brand, marketer, viewer, legal] = await Promise.all(['admin', 'brand', 'marketer', 'viewer', 'legal'].map((u) => w.as(u))) as [Call, Call, Call, Call, Call];
  const c = (await brand('GET', '/v1/connections')).body.data as any[]; gmail = c.find((x) => x.provider === 'gmail').id; hr = c.find((x) => x.provider === 'bamboohr').id; google = c.find((x) => x.provider === 'googledirectory').id; entra = c.find((x) => x.provider === 'entra').id;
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
  }, 60_000);
});

describe('people', () => {
  it('are not accounts and take no seat', async () => { const users = (await admin('GET', '/v1/users')).body.data as any[]; expect(users).toHaveLength(8); expect(users.some((u) => u.email.startsWith('amara'))).toBe(false); expect((await w.anon('POST', '/v1/auth/login', { email: 'amara.osei@acme.example', password: 'galley-demo' })).status).toBe(401); });
  it('are managed by brand admins and super admins only, and never by a connected assistant', async () => {
    for (const c of [marketer, viewer, legal]) { expect((await c('GET', '/v1/people')).status).toBe(403); expect((await c('PUT', '/v1/signatures/rules', { rules: [] })).status).toBe(403); expect((await c('POST', '/v1/signatures/rollouts', { audience: 'pilot' })).status).toBe(403); }
    expect((await w.anon('GET', '/v1/people')).status).toBe(401);
    const robot = { ...w.seeded.actors.brand!, via: 'agent' as const, scopes: ['emails:write', 'emails:read'] as never[] }; await expect(w.s.rollouts.start(robot, 'pilot')).rejects.toThrow(); await expect(w.s.signatures.copyFor(robot, 'x')).rejects.toThrow(); await expect(w.s.employees.links(robot, ['x'])).rejects.toThrow();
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
    const p = (await brand('POST', '/v1/people/imports/connection', { connection_id: hr })).body.data, kinds = Object.fromEntries(p.changes.map((c: any) => [c.email || c.name, c.kind]));
    expect(kinds['ingrid.solheim@acme.example']).toBe('new'); expect(kinds['marguerite.dubois@acme.example']).toBe('update'); expect(kinds['rafael.ortega@acme.example']).toBeUndefined(); expect(Object.values(kinds)).toContain('problem');
    await brand('POST', `/v1/people/imports/${p.id}/apply`); expect((await find('marguerite.dubois')).facts.title).toBe('Branch Manager');
    const asked = ((await box('/_state/bamboohr')).requests as { fields: string[] }[]).flatMap((r) => r.fields); expect(asked.length).toBeGreaterThan(0); for (const f of asked) expect(f).not.toMatch(/pay|birth|ssn|national|home|addressLine|^(city|country|state)$/i);
    const stored = (await w.pool.query('select sources::text x from employees')).rows.map((r) => r.x).join(); for (const secret of ['91000', '1984-05-17', 'Private Lane', 'Hometown', 'private@home', '000-00-0000']) expect(stored).not.toContain(secret);
    await box('/bamboohr/_person', { employeeId: '111', status: 'Inactive' }); await box('/bamboohr/_remove', { employeeId: '109' });
    const q = (await brand('POST', '/v1/people/imports/connection', { connection_id: hr })).body.data, k2 = Object.fromEntries(q.changes.map((c: any) => [c.email, c.kind])); expect(k2['wren.abernathy@acme.example']).toBe('left'); expect(k2['ingrid.solheim@acme.example']).toBe('missing');
    await brand('POST', `/v1/people/imports/${q.id}/apply`); expect((await all('&show=left')).data.map((x: any) => x.email)).toContain('wren.abernathy@acme.example'); expect((await find('ingrid.solheim')).missing_from_source).toBe(true);
  });
  it('keeps a correction through the next sync, and gives the detail back when it is cleared', async () => {
    const id = (await find('marguerite.dubois')).id; await brand('PATCH', `/v1/people/${id}`, { edits: { title: 'Head of Branch' } });
    const p = (await brand('POST', '/v1/people/imports/connection', { connection_id: hr })).body.data; await brand('POST', `/v1/people/imports/${p.id}/apply`); expect(await find('marguerite.dubois')).toMatchObject({ facts: { title: 'Head of Branch' }, from: { title: 'admin' } });
    await brand('PATCH', `/v1/people/${id}`, { edits: { title: null } }); expect((await find('marguerite.dubois')).facts.title).toBe('Branch Manager');
    expect((await brand('PATCH', `/v1/people/${id}`, { edits: { pronouns: 'she/her' } })).status).toBe(403); expect((await brand('PATCH', `/v1/people/${id}`, { edits: { booking: 'javascript:alert(1)' } })).status).toBe(422); expect((await brand('PATCH', `/v1/people/${id}`, { edits: { email: 'x@y.example' } })).status).toBe(422);
  });
  it('reads Google Workspace and Entra ID beside HR, and says whose word counts', async () => {
    const g = await read(google); expect(g['gabriel.nwosu'].fields).toContainEqual({ field: 'mail', from: '', to: 'google' }); expect((await find('gabriel.nwosu')).mail).toEqual({ system: 'google', from: 'google', clash: false });
    // Felix moved. His Google account is switched off, and he still works here.
    expect((await find('felix.brandt')).left).toBe(false); const e = await read(entra); expect(Object.keys(e)).not.toContain('guest'); expect((await find('felix.brandt'))).toMatchObject({ left: false, mail: { system: 'microsoft', from: 'entra' }, from: { title: 'hr' } });
    expect((await find('ingrid.solheim'))).toMatchObject({ mail: { system: 'microsoft' } }); expect(Object.keys((await brand('GET', '/v1/people/settings')).body.data.synced_at).sort()).toEqual(['entra', 'google', 'hr']);
    expect((await find('priyanka.raghunathan-whitcombe')).missing_from_source).toBe(false); expect((await w.pool.query('select sources::text x from employees')).rows.map((r) => r.x).join()).not.toMatch(/555 010 0000|Private Lane|CC-91|private@home/);
  });
  it('announces only what a signature would show, and still notes that the source knows them', async () => {
    await box('/googledirectory/_person', { employeeId: '104', organizations: [{ title: 'Another title', department: 'Client Service', location: 'Boston', primary: true }] }); const title = (await find('leo.tan')).facts.title, g = await read(google); expect(g['leo.tan']).toMatchObject({ kind: 'link', fields: [] }); expect((await find('leo.tan')).facts.title).toBe(title); expect((await read(google))['leo.tan'].kind).toBe('same');
  });
  it('takes the mail system from a person, then a rule, then the sources', async () => {
    const id = (await find('tomek.zielinski') ?? await find('tomasz.zielinski')).id, mail = async () => (await brand('GET', `/v1/people/${id}`)).body.data.mail; expect(await mail()).toMatchObject({ system: 'google', from: 'google' });
    expect((await brand('PATCH', '/v1/people/settings', { mail_rules: [{ system: 'microsoft', match: { offices: ['Toronto'], domains: ['acme.example'] } }] })).status).toBe(200); expect(await mail()).toMatchObject({ system: 'microsoft', from: 'rule' });
    expect((await brand('POST', '/v1/people/mail', { ids: [id], mail: 'google' })).body.data.changed).toBe(1); expect(await mail()).toMatchObject({ system: 'google', from: 'hand' });
    await brand('PATCH', '/v1/people/settings', { mail_rules: [] }); await brand('PATCH', `/v1/people/${id}`, { mail: null }); expect(await mail()).toMatchObject({ from: 'google' }); expect((await marketer('POST', '/v1/people/mail', { ids: [id], mail: 'google' })).status).toBe(403);
    expect((await brand('PATCH', '/v1/people/settings', { mail_rules: [{ system: 'microsoft', match: { domains: ['not a domain'] } }] })).status).toBe(422);
  });
  it('writes no names or details to the audit log', async () => { const log = (await w.pool.query("select data::text x, target_id from audit_log where action like 'person%' or action like 'people%'")).rows.map((r) => r.x).join(); expect(log.length).toBeGreaterThan(50); expect(log).not.toMatch(/Amara|Leo|Tan|@acme|555|Branch Manager/); });
  it('follows the company directory, which sends work details with each account', async () => {
    await w.s.employees.fromDirectory(w.d.db as never, { tenantId: w.seeded.tenantId, userId: 'scim', name: 'Directory', via: 'service', clientName: 'scim' } as never, { id: 'u1', email: 'dir@acme.example', name: 'Dir Person', active: true, work: { title: 'Clerk', department: 'Ops', phone: '', mobile: '', office: 'Boston', address: '', country: '' } });
    expect(await find('dir')).toMatchObject({ facts: { title: 'Clerk', address: '100 Harbor Street, Boston, MA 02110' }, country: 'US', from: { title: 'scim' } });
  });
});

it('gives a country the code in use today, not a retired one with the same name', () => { expect(['United Kingdom', 'France', 'Germany', 'fr', 'Nowhere'].map(countryCode)).toEqual(['GB', 'FR', 'DE', 'FR', '']); });
describe('several sources about one person', () => {
  const rec = (active: boolean, o: Partial<SourceRecord> = {}): SourceRecord => ({ key: 'k', active, at: '', facts: {}, ...o }), nobody = { facts: {}, country: '', groups: [] };
  it('counts a switched-off account as leaving only when no other directory still has them', () => {
    expect(hasLeft({ google: rec(false), entra: rec(true) })).toBe(false); expect(hasLeft({ google: rec(false) })).toBe(true); expect(hasLeft({ scim: rec(false) })).toBe(true); expect(hasLeft({ google: rec(false), entra: rec(false) })).toBe(true); expect(hasLeft({ google: rec(false), hr: rec(true) })).toBe(false); expect(hasLeft({ google: rec(false), hr: rec(true, { missing: true }) })).toBe(true); expect(hasLeft({ entra: rec(true), hr: rec(false) })).toBe(true); expect(hasLeft({ entra: rec(true), hand: rec(false) })).toBe(true); expect(hasLeft({})).toBe(false);
  });
  it('asks a person to choose when two sources name different mail systems', () => {
    const m = (sources: object, mailSystem: 'google' | null = null) => mailOf({ email: 'a@b.example', sources, mailSystem }, nobody, []); const g = { facts: { mail: 'google' } }, o = { facts: { mail: 'microsoft' } };
    expect(m({ google: rec(true, g), entra: rec(true, o) })).toEqual({ system: null, from: null, clash: true }); expect(m({ google: rec(false, g), entra: rec(true, o) })).toEqual({ system: 'microsoft', from: 'entra', clash: false }); expect(m({ google: rec(true, g), entra: rec(true, o) }, 'google')).toEqual({ system: 'google', from: 'hand', clash: false }); expect(m({})).toEqual({ system: null, from: null, clash: false });
  });
  it('puts corrections before HR, HR before Entra ID, Entra ID before Google, and those before SCIM and files', () => {
    const order = ['hr', 'entra', 'google', 'scim', 'csv', 'hand'], sources: Record<string, SourceRecord> = Object.fromEntries([...order].reverse().map((k) => [k, rec(true, { facts: { title: k } })])), title = (edits = {}) => personOf({ id: '1', email: 'a@b.example', sources, edits, photoId: null, leftAt: null }, []).facts.title;
    expect(title({ title: { value: 'mine', by: 'person', at: '' } })).toBe('mine'); for (const k of order) { expect(title()).toBe(k); delete sources[k]; }
  });
  it('flags someone missing from one directory only when no other directory has them', () => { const gone = (sources: object) => personOf({ id: '1', email: 'a@b.example', sources, edits: {}, photoId: null, leftAt: null }, []).missing; expect(gone({ google: rec(true, { missing: true }) })).toBe(true); expect(gone({ google: rec(true, { missing: true }), entra: rec(true) })).toBe(false); expect(gone({ hr: rec(true, { missing: true }), entra: rec(true) })).toBe(true); });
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
    expect((await marketer('GET', `/v1/signatures/${sig}/people?day=2099-01-01`)).body.data.people[0].html).not.toContain('Planning ahead');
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
    const id = (await find('amara.osei')).id; expect((await brand('POST', `/v1/people/${id}/signature`)).status).toBe(409); const s = await brand('POST', '/v1/signatures/rollouts', { audience: 'pilot' }); expect(s.status).toBe(409); expect(s.body.error.message).toContain('not approved');
    await brand('PUT', '/v1/signatures/rules', { rules: keep }); const c = (await brand('POST', `/v1/people/${id}/signature`)).body.data; expect(c.html).toMatch(/^<table/); expect(c.html).not.toContain('data-g-'); expect(c.text).toContain('Amara Osei');
  });
  it('makes everyone wait for the pilot group', async () => { const r = await brand('POST', '/v1/signatures/rollouts', { audience: 'everyone' }); expect(r.status).toBe(409); expect(r.body.error.message).toContain('pilot group in Gmail first'); expect((await brand('GET', '/v1/signatures/rollouts')).body.data).toEqual([]); });
  it('sends to both systems at once, and says how it went for each person', async () => {
    await brand('PATCH', `/v1/people/${(await find('leo.tan')).id}`, { pilot: true }); expect(await plan('pilot')).toMatchObject({ people: 3, google: 2, microsoft: 1, held: [] });
    await box('/gmail/_edit', { email: 'amara.osei@acme.example', signature: '<div>My own old signature</div>' }); await box('/gmail/_block', { email: 'leo.tan@acme.example', on: true });
    const r = await roll('pilot'); expect(r.results.map((x: any) => [x.person.name, x.system, x.status])).toEqual([['Leo Tan', 'google', 'failed'], ['Amara Osei', 'google', 'done'], ['Felix Brandt', 'microsoft', 'done']]); expect(await mailbox('amara.osei')).toContain('Senior Wealth Advisor'); expect(await mailbox('felix.brandt')).toBeUndefined(); expect(await mailbox('gabriel.nwosu')).toBeUndefined();
    await box('/gmail/_block', { email: 'leo.tan@acme.example', on: false }); expect((await brand('POST', `/v1/signatures/rollouts/${r.id}/retry`)).status).toBe(200); expect((await settled(r.id)).results.every((x: any) => x.status === 'done')).toBe(true); expect((await brand('POST', `/v1/signatures/rollouts/${r.id}/retry`)).status).toBe(409);
    expect((await brand('GET', '/v1/signatures/rollouts')).body.data[0]).toMatchObject({ systems: ['google', 'microsoft'], count: { done: 3 } });
  });
  it('judges the pilot in each system by itself, and never calls an offer a fetch', async () => {
    const before = (await states())['felix.brandt']; expect(before).toMatchObject({ gmail: null, outlook: { state: 'ready', fetched_at: null, offered: true } });
    const lost = (await all('&show=no_mail')).data as any[]; expect(lost.length).toBeGreaterThan(0); expect(reasons(await plan('everyone'))).toContain('Galley does not know whether they use Google or Microsoft 365.'); await brand('POST', '/v1/people/mail', { ids: lost.map((x) => x.id), mail: 'google' }); expect((await all('&show=no_mail')).data).toEqual([]);
    const p = await plan('everyone'); expect(p.google).toBeGreaterThan(1); expect(p.microsoft).toBe(0); expect(p.held).toEqual([{ reason: 'Waiting for someone in the pilot group to start a message in Outlook with this version.', people: expect.any(Number), system: 'microsoft', signature: 'Acme signature' }]);
    const got = await ask('102'); expect(got.status).toBe(200); expect(got.body.html).toContain('Felix Brandt'); const after = (await states())['felix.brandt'].outlook; expect(after).toMatchObject({ state: 'fetched', fetched_with: 'Outlook on the web' }); expect(after.fetched_at).toBeTruthy();
    expect(await plan('everyone')).toMatchObject({ held: [] }); expect((await plan('everyone')).microsoft).toBeGreaterThan(1);
  });
  it('holds back only the people it cannot reach, with the reason', async () => {
    const id = (await find('leo.tan')).id, clash = async (mail: string | null) => brand('PATCH', `/v1/people/${id}`, { mail });
    await clash('microsoft'); expect((await states())['leo.tan']).toMatchObject({ gmail: { restorable: true }, outlook: { state: 'none' } }); await clash(null);
    const { outlook } = (await admin('GET', '/v1/people/settings')).body.data; await admin('PATCH', '/v1/people/settings', { outlook: null }); const p = await plan('everyone'); expect(reasons(p)).toContain('The Outlook add-in is not set up yet.'); expect(p.google).toBeGreaterThan(1);
    await admin('PATCH', '/v1/people/settings', { outlook: { directory_id: outlook.directoryId, client_id: outlook.clientId } }); const felix = (await find('felix.brandt')).id; await brand('PATCH', `/v1/people/${felix}`, { pilot: false }); await w.d.db.delete(t.signatureResults).where(eq(t.signatureResults.employeeId, felix)); expect(reasons(await plan('everyone'))).toContain('Nobody in the pilot group uses Outlook'); await brand('PATCH', `/v1/people/${felix}`, { pilot: true }); expect(reasons(await plan('everyone'))).toContain('Send this version to the pilot group in Outlook first.'); await roll('pilot'); expect(await plan('everyone')).toMatchObject({ held: [] });
  });
  it('is not fooled by the way the mail service rewrites HTML', async () => {
    expect((await states())['amara.osei'].gmail.state).toBe('current'); const c = await brand('POST', '/v1/signatures/check', {}); await settled(c.body.data.id); expect((await states())['amara.osei'].gmail.state).toBe('current');
    const ours = await mailbox('amara.osei'); await box('/gmail/_edit', { email: 'amara.osei@acme.example', signature: '<div>Something else</div>' }); await settled((await brand('POST', '/v1/signatures/check', {})).body.data.id); expect((await states())['amara.osei'].gmail.state).toBe('changed'); expect((await states())['leo.tan'].gmail.state).toBe('current'); await box('/gmail/_edit', { email: 'amara.osei@acme.example', signature: ours });
    expect(fingerprint('<div dir="ltr"><b>A</b> <a href="https://x.example">L</a></div>')).toBe(fingerprint('<table><tr><td>A&nbsp;<a href="https://x.example/">L</a></td></tr></table>')); expect(fingerprint('<a href="https://x.example">L</a>')).not.toBe(fingerprint('<a href="https://y.example">L</a>'));
  });
  it('keeps the very first signature through later rollouts, encrypted, and puts it back', async () => {
    const r = await roll('everyone'); expect(r.results.filter((x: any) => x.status === 'done').length).toBeGreaterThan(5); await roll('pilot');
    const rows = (await w.pool.query('select original from signature_mailboxes where original is not null')).rows; expect(rows.length).toBeGreaterThan(2); expect(rows.map((x) => x.original).join()).not.toContain('old signature');
    const id = (await find('amara.osei')).id; await settled((await brand('POST', '/v1/signatures/restore', { system: 'google', people: [id] })).body.data.id); expect(await mailbox('amara.osei')).toContain('My own old signature'); expect((await states())['amara.osei'].gmail).toMatchObject({ state: 'restored', restorable: false });
  });
  it('never destroys a signature someone wrote themselves after a rollout', async () => {
    const id = (await find('amara.osei')).id, back = async () => settled((await brand('POST', '/v1/signatures/restore', { system: 'google', people: [id] })).body.data.id); await roll('pilot');
    await box('/gmail/_edit', { email: 'amara.osei@acme.example', signature: '<div>Written by me later</div>' });
    // Putting the older one back would lose the newer one, so nothing is written and the result says so.
    const left = (await back()).results[0]; expect(left).toMatchObject({ status: 'skipped' }); expect(left.message).toContain('Left alone'); expect(await mailbox('amara.osei')).toContain('Written by me later'); expect((await states())['amara.osei'].gmail).toMatchObject({ state: 'changed', restorable: true });
    // A rollout does write, and first saves the newer one. Sending twice must not take Galley's own signature for theirs.
    await roll('pilot'); await roll('pilot'); expect(await mailbox('amara.osei')).toContain('Amara Osei'); expect((await back()).results[0].status).toBe('done'); expect(await mailbox('amara.osei')).toContain('Written by me later');
  });
  it('restores someone who has left, and never writes a new signature for them', async () => {
    const id = (await find('gabriel.nwosu')).id; await brand('PATCH', `/v1/people/${id}`, { left: true }); expect((await states())['gabriel.nwosu']).toMatchObject({ left: true, gmail: { restorable: true } });
    expect((await roll('everyone')).results.some((x: any) => x.person.id === id)).toBe(false); const r = await settled((await brand('POST', '/v1/signatures/restore', { system: 'google', people: [id] })).body.data.id); expect(r.results[0].status).toBe('done');
  });
  it('names mailboxes with old details or an ended banner', async () => {
    const id = (await find('leo.tan')).id; expect((await states())['leo.tan'].gmail.state).toBe('current'); await brand('PATCH', `/v1/people/${id}`, { edits: { title: 'Team Lead' } }); expect((await states())['leo.tan'].gmail.state).toBe('details'); await brand('PATCH', `/v1/people/${id}`, { edits: { title: null } });
    const [r] = await w.d.db.select().from(t.signatureReleases).where(eq(t.signatureReleases.emailId, sig)), doc = structuredClone(r!.doc), b = doc.modules.find((m) => m.when?.to)!; const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10); b.when = { from: day(-9), to: day(-1) };
    await w.d.db.update(t.signatureReleases).set({ doc }).where(eq(t.signatureReleases.id, r!.id)); await w.d.db.update(t.signatureMailboxes).set({ appliedAt: new Date(Date.now() - 3 * 864e5) }).where(eq(t.signatureMailboxes.employeeId, id)); expect((await states())['leo.tan'].gmail.state).toBe('dates');
    await w.d.db.update(t.signatureReleases).set({ doc: r!.doc }).where(eq(t.signatureReleases.id, r!.id));
  });
  it('refuses pictures from this computer for every real mail service, whatever the connection claims', async () => {
    const [c] = await w.d.db.select().from(t.connections).where(eq(t.connections.id, gmail)), set = (v: object) => w.d.db.update(t.connections).set(v).where(eq(t.connections.id, gmail)), held = async () => reasons(await plan('pilot'));
    expect(await held()).toBe(''); await set({ sandbox: false }); expect(await held()).toContain('would not load'); await set({ sandbox: true, baseUrl: 'https://gmail.googleapis.com' }); expect(await held()).toContain('would not load'); await set({ sandbox: c!.sandbox, baseUrl: c!.baseUrl });
    for (const u of ['http://localhost:4710', 'https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://galley.local', 'https://intranet', 'http://galley.example']) expect(localImages('', u), u).toBe(true);
    expect(localImages('<img alt="" src="https://img.acme.example/a.png">', 'https://galley.example')).toBe(false); expect(localImages('<img alt="" src="http://localhost/a.png">', 'https://galley.example')).toBe(true);
  });
  it('stops when the person who started it loses the role', async () => {
    const [r] = await w.d.db.insert(t.signatureRollouts).values({ tenantId: w.seeded.tenantId, connectionId: gmail, audience: 'pilot', createdBy: w.seeded.actors.marketer!.userId }).returning(), id = (await find('felix.brandt')).id; await w.d.db.insert(t.signatureResults).values({ rolloutId: r!.id, employeeId: id, system: 'google', releaseId: (await w.d.db.select().from(t.signatureReleases))[0]!.id });
    await w.s.rollouts.process(r!.id); expect((await settled(r!.id)).results[0]).toMatchObject({ status: 'skipped' });
  });
  it('picks up a run that a stopped server left behind, without doing anyone twice', async () => {
    const release = (await w.d.db.select().from(t.signatureReleases).where(eq(t.signatureReleases.emailId, sig)))[0]!.id, [r] = await w.d.db.insert(t.signatureRollouts).values({ tenantId: w.seeded.tenantId, connectionId: gmail, audience: 'pilot', createdBy: w.seeded.actors.brand!.userId }).returning(), [a, f] = [(await find('amara.osei')).id, (await find('leo.tan')).id];
    await w.d.db.insert(t.signatureResults).values([{ rolloutId: r!.id, employeeId: a, system: 'google', releaseId: release, status: 'working', updatedAt: new Date(Date.now() - 3600_000) }, { rolloutId: r!.id, employeeId: f, system: 'google', releaseId: release, status: 'done' }]); expect((await brand('POST', '/v1/signatures/rollouts', { audience: 'pilot' })).status).toBe(409);
    const writes = async () => ((await box('/_state/gmail')).writes as any[]).filter((x) => x.email.startsWith('leo')).length, n = await writes(); await Promise.all([w.s.rollouts.process(r!.id), w.s.rollouts.process(r!.id)]); const done = await settled(r!.id); expect(done.results.map((x: any) => x.status)).toEqual(['done', 'done']); expect(await writes()).toBe(n);
  });
  it('keeps the saved original when the connection is made again', async () => {
    const before = (await w.d.db.select().from(t.signatureMailboxes)).filter((m) => m.original).length, old = (await admin('GET', '/v1/providers')).body.data.connections.find((x: any) => x.id === 'gmail'); expect(old.kind).toBe('mailbox'); expect(before).toBeGreaterThan(0);
    const [c] = await w.d.db.select().from(t.connections).where(eq(t.connections.id, gmail)); await admin('DELETE', `/v1/connections/${gmail}`); const [again] = await w.d.db.insert(t.connections).values({ tenantId: c!.tenantId, provider: 'gmail', name: 'Again', baseUrl: c!.baseUrl, authUrl: c!.authUrl, credentials: c!.credentials, settings: c!.settings, sandbox: true }).returning(); gmail = again!.id;
    expect((await states())['leo.tan'].gmail.restorable).toBe(true); expect((await w.d.db.select().from(t.signatureResults).where(eq(t.signatureResults.system, 'microsoft'))).length).toBeGreaterThan(0);
  });
  it('erases a person and everything kept about them', async () => {
    const id = (await find('leo.tan')).id; expect((await brand('DELETE', `/v1/people/${id}`)).status).toBe(200); expect(await w.d.db.select().from(t.signatureMailboxes).where(eq(t.signatureMailboxes.employeeId, id))).toEqual([]); expect(await w.d.db.select().from(t.signatureResults).where(eq(t.signatureResults.employeeId, id))).toEqual([]);
    expect(await w.d.db.select().from(t.assets).where(and(eq(t.assets.emailId, `person:${id}`)))).toEqual([]);
  });
});

describe('Outlook', () => {
  const directoryId = '11111111-2222-4333-8444-555555555555', clientId = '66666666-7777-4888-8999-aaaaaaaaaaaa', real = 'bbbbbbbb-1111-4222-8333-cccccccccccc', sandbox = { directory_id: SANDBOX_ENTRA.directoryId, client_id: SANDBOX_ENTRA.clientId };
  it('gives each person their own signature and nobody else’s', async () => {
    await roll('pilot'); expect((await ask('102')).body.html).toContain('Felix Brandt'); await roll('everyone'); const p = await ask('103', { preferred_username: 'felix.brandt@acme.example' }, 'Outlook/PC'); expect(p.body.html).toContain('Priyanka'); expect(p.body.html).not.toContain('Felix'); expect((await states())['priyanka.raghunathan-whitcombe'].outlook.fetched_with).toBe('Classic Outlook on Windows');
    // The company has read Entra ID, so a known user name with an unknown account is not enough.
    expect((await ask('999', { preferred_username: 'felix.brandt@acme.example' })).status).toBe(204); expect((await ask('901')).status).toBe(204); expect((await w.anon('GET', `/outlook/${w.s.outlook.keyOf(w.seeded.tenantId)}/signature?email=felix.brandt@acme.example`)).status).toBe(401);
    for (const c of [{ aud: clientId }, { tid: directoryId }, { iss: 'https://evil.example' }, { scp: 'other' }, { exp: 1 }, { badSignature: true }]) expect((await ask('102', c)).status, JSON.stringify(c)).toBe(401);
  });
  it('never answers one company’s people from another company that typed in the same IDs', async () => {
    const [other] = await w.d.db.insert(t.tenants).values({ name: 'Other company', slug: 'other-company' }).returning(), [conf] = await w.d.db.select().from(t.signatureSettings).where(eq(t.signatureSettings.tenantId, w.seeded.tenantId));
    await w.d.db.insert(t.signatureSettings).values({ tenantId: other!.id, outlook: conf!.outlook }); await w.d.db.insert(t.employees).values({ tenantId: other!.id, email: 'felix.brandt@acme.example', sources: {} });
    try {
      const { token } = await box('/entra/_user-token', { oid: oid('102') }), theirs = w.s.outlook.keyOf(other!.id); expect((await ask('102')).body.html).toContain('Felix Brandt'); expect(await w.s.outlook.signatureFor(theirs, token)).toBeNull(); expect((await ask('102')).body.html).toContain('Felix Brandt');
      expect((await w.anon('GET', `/outlook/${directoryId}/signature`, undefined, { authorization: `Bearer ${token}` })).status).toBe(401); await w.d.db.update(t.signatureSettings).set({ outlook: { directoryId, clientId } }).where(eq(t.signatureSettings.tenantId, other!.id)); await expect(w.s.outlook.signatureFor(theirs, token)).rejects.toThrow('prove');
    } finally { await w.d.db.delete(t.employees).where(eq(t.employees.tenantId, other!.id)); await w.d.db.delete(t.signatureSettings).where(eq(t.signatureSettings.tenantId, other!.id)); }
  });
  it('stops offering without claiming to have changed Outlook, and refuses someone who left', async () => {
    const id = (await find('hana.kimura')).id; expect((await ask('107')).status).toBe(200); const n = (await w.pool.query('select count(*) from audit_log')).rows[0].count; await ask('107'); expect((await w.pool.query('select count(*) from audit_log')).rows[0].count).toBe(n);
    await settled((await brand('POST', '/v1/signatures/restore', { system: 'microsoft', people: [id] })).body.data.id); expect((await ask('107')).status).toBe(204); expect((await states())['hana.kimura'].outlook).toMatchObject({ state: 'stopped', offered: false });
    const felix = (await find('felix.brandt')).id; await brand('PATCH', `/v1/people/${felix}`, { left: true }); expect((await ask('102')).status).toBe(204); await brand('PATCH', `/v1/people/${felix}`, { left: false });
  });
  it('trusts the sandbox only while everything runs on this computer', async () => {
    const away = new OutlookService({ ...w.d, env: { ...w.d.env, WEB_URL: 'https://galley.acme-mail.com' } }, w.s.signatures), token = (await box('/entra/_user-token', { oid: oid('103') })).token, key = w.s.outlook.keyOf(w.seeded.tenantId); expect(await w.s.outlook.signatureFor(key, token)).not.toBeNull(); await expect(away.signatureFor(key, token)).rejects.toThrow('prove');
    const { WEB_URL } = w.d.env; w.d.env.WEB_URL = 'https://galley.acme-mail.com'; try { await expect(w.s.employees.saveSettings(w.seeded.actors.admin!, { outlook: { directoryId: sandbox.directory_id, clientId: sandbox.client_id } })).rejects.toThrow('sandbox’s directory'); } finally { w.d.env.WEB_URL = WEB_URL; }
  });
  it('makes a manifest for desktop, web and phones, and refuses one for a local address', async () => {
    expect((await admin('GET', '/v1/signatures/outlook/manifest')).status).toBe(409); expect((await brand('GET', '/v1/signatures/outlook/manifest')).status).toBe(403);
    const o = new OutlookService({ ...w.d, env: { ...w.d.env, API_URL: 'https://galley.acme-mail.com', WEB_URL: 'https://galley.acme-mail.com' } }, w.s.signatures), xml = await o.manifest(w.seeded.actors.admin!), key = o.keyOf(w.seeded.tenantId);
    expect(xml).toContain('<Permissions>ReadWriteItem</Permissions>'); expect(xml.match(/Type="OnNewMessageCompose"/g)).toHaveLength(2); expect(xml).toContain('<MobileFormFactor>'); expect(xml).toContain('<bt:Sets DefaultMinVersion="1.5">'); expect(xml).toContain(`<Resource>api://galley.acme-mail.com/${SANDBOX_ENTRA.clientId}</Resource>`); expect(xml).toContain(`https://galley.acme-mail.com/outlook/${key}/run.js`); expect(xml).not.toContain('localhost'); expect(await o.manifest(w.seeded.actors.admin!)).toBe(xml);
    const mine = w.s.outlook.keyOf(w.seeded.tenantId); expect((await w.anon('GET', '/.well-known/microsoft-officeaddins-allowed.json')).body.allowed).toEqual([`${w.d.env.API_URL}/outlook/${mine}/run.js`]); const page = await w.anon('GET', `/outlook/${mine}/run.html`); expect(page.raw.toString()).toContain('office.js'); /* Outlook on the web shows it in a frame and it loads Microsoft’s script. */ expect(page.headers['x-frame-options']).toBeUndefined(); expect(page.headers['content-security-policy']).toBeUndefined(); expect((await w.anon('GET', `/outlook/${directoryId}/run.js`)).status).toBe(404); expect((await w.anon('GET', '/outlook/icon-80.png')).headers['content-type']).toBe('image/png');
  });
  it('finds someone by user name once when Entra ID was never read, and by Microsoft’s ID from then on', async () => {
    const [conf] = await w.d.db.select().from(t.signatureSettings); await w.d.db.update(t.signatureSettings).set({ syncedAt: { hr: 'x' } }); const all = await w.d.db.select().from(t.employees); for (const e of all) { const { entra: _gone, ...rest } = e.sources; await w.d.db.update(t.employees).set({ sources: rest }).where(eq(t.employees.id, e.id)); }
    const good = await generateKeyPair('RS256'), jwk = { ...(await exportJWK(good.publicKey)), kid: 'k', alg: 'RS256' }, o = new OutlookService(w.d, w.s.signatures, () => createLocalJWKSet({ keys: [jwk] })), at = { directory_id: directoryId, client_id: clientId };
    const token = (c: Record<string, unknown> = {}) => new SignJWT({ aud: clientId, iss: `https://login.microsoftonline.com/${directoryId}/v2.0`, tid: directoryId, oid: real, scp: 'access_as_user', preferred_username: 'Priyanka.Raghunathan-Whitcombe@acme.example', ...c }).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuedAt().setExpirationTime('5m').sign(good.privateKey);
    expect((await brand('PATCH', '/v1/people/settings', { outlook: at })).status).toBe(403); expect((await admin('PATCH', '/v1/people/settings', { outlook: at })).status).toBe(200); expect(await o.signatureFor(o.keyOf(w.seeded.tenantId), await token())).toBeNull(); // Offered in the sandbox, not in the real Outlook.
    await w.d.db.update(t.signatureMailboxes).set({ service: 'outlook' }).where(eq(t.signatureMailboxes.service, 'outlook:sandbox'));
    expect((await o.signatureFor(o.keyOf(w.seeded.tenantId), await token()))!.html).toContain('Priyanka'); expect(await o.signatureFor(o.keyOf(w.seeded.tenantId), await token({ oid: 'bbbbbbbb-1111-4222-8333-dddddddddddd' }))).toBeNull(); expect((await o.signatureFor(o.keyOf(w.seeded.tenantId), await token({ preferred_username: 'renamed@acme.example' })))!.html).toContain('Priyanka');
    expect((await w.pool.query("select count(*)::int n from audit_log where action = 'person.outlook_linked' and tenant_id = $1", [w.seeded.tenantId])).rows[0].n).toBe(1); await brand('PATCH', `/v1/people/${(await find('felix.brandt')).id}`, { pilot: true }); expect((await plan('pilot')).held.map((h: any) => h.reason).join()).toContain('would not load');
    await w.d.db.update(t.signatureSettings).set({ outlook: conf!.outlook, syncedAt: conf!.syncedAt });
  });
});

describe('the script Outlook runs', () => {
  const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms)), at = { address: 'https://g.example/outlook/k', host: 'g.example', clientId: 'c', directoryId: 'd' };
  interface Run { status?: number; type?: string; noToken?: boolean; offline?: boolean; hang?: boolean; library?: string; nested?: boolean; bridge?: (m: any) => any; old?: boolean }
  const run = async (o: Run = {}) => {
    const did: string[] = [], tokens: string[] = [], timers: { f: () => void; ms: number }[] = []; let completed = 0, answer: ((x: unknown) => void) | undefined, handler: any;
    const body = { getTypeAsync: (f: (r: object) => void) => f({ status: 'succeeded', value: o.type ?? 'html' }), ...(o.old ? {} : { setSignatureAsync: (v: string, x: { coercionType: string }, f: () => void) => { did.push(`set ${x.coercionType} ${v}`); f(); } }) };
    const Office = { CoercionType: { Html: 'html', Text: 'text' }, actions: { associate: (_n: string, f: unknown) => { handler = f; } }, context: { requirements: { isSetSupported: () => !!o.nested }, diagnostics: { platform: 'PC' }, mailbox: { diagnostics: { hostName: 'Outlook' }, item: { body, disableClientSignatureAsync: (f: () => void) => { did.push('own signature off'); f(); } } } } };
    const env: Record<string, any> = { Office, console, crypto: webcrypto, TextEncoder, TextDecoder, URL, setTimeout: (f: () => void, ms: number) => timers.push({ f, ms }), clearTimeout: () => undefined, OfficeRuntime: { auth: { getAccessToken: () => (o.noToken ? Promise.reject(new Error('13001')) : Promise.resolve('legacy')) } }, fetch: async (u: string, x: any) => { tokens.push(x.headers.Authorization); did.push(u); if (o.offline) throw new TypeError('offline'); if (o.hang) await new Promise((ok) => { answer = ok; }); return { status: o.status ?? 200, json: async () => ({ html: '<b>H</b>', text: 'T' }) }; } };
    if (o.bridge) { const heard: ((m: string) => void)[] = []; env.window = env; Object.assign(env, { atob, btoa, performance }); env.nestedAppAuthBridge = { addEventListener: (_t: string, f: (m: string) => void) => heard.push(f), removeEventListener: () => undefined, postMessage: (m: string) => { const q = JSON.parse(m), a = o.bridge!(q); if (a) queueMicrotask(() => heard.forEach((f) => f(JSON.stringify({ messageType: 'NestedAppAuthResponse', requestId: q.requestId, ...a })))); } }; }
    runInNewContext(outlookScript(at, o.library ?? ''), env); handler({ completed: () => { completed++; } }); await settle(o.bridge ? 200 : 20);
    return { did, tokens, completed: () => completed, late: async (ms: number) => { timers.filter((x) => x.ms === ms).forEach((x) => x.f()); await settle(); }, answer: async () => { answer?.(0); await settle(); } };
  };
  const url = 'https://g.example/outlook/k/signature?with=Outlook%2FPC';
  it('switches Outlook’s own signature off only when Galley’s has arrived', async () => {
    const r = await run(); expect(r.did).toEqual([url, 'own signature off', 'set html <b>H</b>']); expect(r.completed()).toBe(1); expect((await run({ type: 'text' })).did.at(-1)).toBe('set text T');
    for (const o of [{ status: 204 }, { status: 500 }, { status: 401 }, { offline: true }, { noToken: true }, { old: true }] as Run[]) { const x = await run(o); expect(x.did.filter((d) => d !== url), JSON.stringify(o)).toEqual([]); expect(x.completed(), JSON.stringify(o)).toBe(1); }
  });
  it('lets go after eight seconds, and a late answer changes nothing', async () => { const r = await run({ hang: true }); expect(r.completed()).toBe(0); await r.late(8000); expect(r.completed()).toBe(1); await r.answer(); expect(r.did).toEqual([url]); expect(r.completed()).toBe(1); });
  it('works when the sign-in library cannot load at all', async () => { const r = await run({ library: 'throw new Error("no window")', nested: true }); expect(r.tokens).toEqual(['Bearer legacy']); expect(r.completed()).toBe(1); });
  describe('with Microsoft’s own library inside', () => {
    const real2 = 'bbbbbbbb-1111-4222-8333-cccccccccccc'; let library = ''; beforeAll(async () => { library = await signInLibrary(); });
    const account = { homeAccountId: `${real2}.d`, environment: 'login.microsoftonline.com', tenantId: 'd', username: 'a@b.example', localAccountId: real2 };
    const bridge = (token: (q: any) => any) => (q: any) => (q.method === 'GetInitContext' ? { success: true, initContext: { capabilities: { queryAccount: true }, sdkName: 'test', sdkVersion: '1', accountContext: account } } : token(q));
    const jwt = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ oid: real2, tid: 'd', iss: 'x', aud: 'c' })).toString('base64url')}.x`;
    it('is one file in the language classic Outlook knows, and loads without a page', async () => { const code = outlookScript(at, library); expect(() => parse(code, { ecmaVersion: 2016 })).not.toThrow(); expect((await run({ library })).tokens).toEqual(['Bearer legacy']); });
    it('asks for a nested token first, for Galley’s own scope', async () => {
      const asked: any[] = [], r = await run({ library, nested: true, bridge: bridge((q) => { asked.push(q); return { success: true, token: { id_token: jwt, access_token: 'nested', scope: 'api://g.example/c/access_as_user', expires_in: 3600 }, account }; }) });
      expect(asked[0]?.method).toBe('GetToken'); expect(JSON.stringify(asked[0].tokenParams)).toContain('api://g.example/c/access_as_user'); expect(r.tokens).toEqual(['Bearer nested']); expect(r.completed()).toBe(1);
    });
    it('falls back when nested sign-in fails or is slow', async () => {
      const r = await run({ library, nested: true, bridge: bridge(() => ({ success: false, error: { status: 'USER_INTERACTION_REQUIRED' } })) }); expect(r.tokens).toEqual(['Bearer legacy']);
      const slow = await run({ library, nested: true, bridge: bridge(() => null) }); expect(slow.tokens).toEqual([]); await slow.late(3000); expect(slow.tokens).toEqual(['Bearer legacy']); expect(slow.completed()).toBe(1);
    });
  });
  describe('replies, and mail that stays inside', () => {
    const answer = { html: '<b>all</b>', text: 'all', internal: { domains: ['acme.example'], html: '<b>inside</b>', text: 'inside' } };
    const someone = (address: string, recipientType = 'user') => ({ emailAddress: address, recipientType }), ana = someone('ana@acme.example'), ben = someone('Ben@ACME.example', 'externalUser'), client = someone('kim@client.example', 'externalUser');
    interface Mail { to?: unknown; cc?: unknown; bcc?: unknown; compose?: string; answer?: object; sets?: string[]; keeps?: boolean; /** Runs once, just after the first signature is put in. */ during?: (m: Mail) => void }
    /** One message being written in an Outlook that remembers what happened to it. */
    const message = (m: Mail) => {
      const put: string[] = [], asked: string[] = [], kept = new Map<string, string>(), handlers = new Map<string, (e: object) => void>(); let during = m.during;
      const list = (k: 'to' | 'cc' | 'bcc') => ({ getAsync: (f: (r: object) => void) => (m[k] === 'fails' ? f({ status: 'failed', error: {} }) : f({ status: 'succeeded', value: m[k] ?? [] })) }), ok = (f: (r: object) => void, value?: unknown) => f({ status: 'succeeded', value });
      const item = {
        to: list('to'), cc: list('cc'), bcc: list('bcc'), from: { getAsync: (f: (r: object) => void) => ok(f, ana) }, getComposeTypeAsync: (f: (r: object) => void) => (m.compose === 'fails' ? f({ status: 'failed' }) : ok(f, { composeType: m.compose ?? 'newMail', coercionType: 'html' })),
        body: { getTypeAsync: (f: (r: object) => void) => ok(f, 'html'), setSignatureAsync: (html: string, _o: object, f: (r: object) => void) => { put.push(html.replace(/<.?b>/g, '')); during?.(m); during = undefined; ok(f); } }, disableClientSignatureAsync: (f: (r: object) => void) => ok(f),
        sessionData: { setAsync: (k: string, v: string, f: (r: object) => void) => { if (m.keeps === false) return f({ status: 'failed' }); kept.set(k, v); ok(f); }, getAsync: (k: string, f: (r: object) => void) => (kept.has(k) ? ok(f, kept.get(k)) : f({ status: 'failed' })), removeAsync: (k: string, f: (r: object) => void) => { kept.delete(k); ok(f); } },
      };
      const Office = { CoercionType: { Html: 'html', Text: 'text' }, actions: { associate: (n: string, f: (e: object) => void) => handlers.set(n, f) }, context: { requirements: { isSetSupported: (n: string, v: string) => (m.sets ?? ['Mailbox 1.11']).includes(`${n} ${v}`) }, diagnostics: { platform: 'PC' }, mailbox: { diagnostics: { hostName: 'Outlook' }, item } } };
      runInNewContext(outlookScript(at, ''), { Office, console, setTimeout, clearTimeout, OfficeRuntime: { auth: { getAccessToken: async () => 't' } }, fetch: async (u: string) => { asked.push(u.split('/signature')[1]!); return { status: 200, json: async () => m.answer ?? answer }; } });
      const fire = async (n = 'onNewMessage') => { let done = 0; handlers.get(n)!({ completed: () => { done++; } }); await settle(); expect(done).toBe(1); return put.at(-1); };
      return { m, put, asked, fire };
    };
    it('asks Outlook whether a message is a reply, whatever its subject says', async () => {
      for (const [compose, mode] of [['newMail', ''], ['reply', '&mode=compact'], ['forward', '&mode=compact'], ['fails', '']] as const) { const x = message({ compose }); await x.fire(); expect(x.asked, compose).toEqual([`?with=Outlook%2FPC${mode}&from=ana%40acme.example`]); }
    });
    it('uses the internal version only when every recipient is known to be a colleague', async () => {
      expect(await message({ to: [ana], cc: [ben] }).fire()).toBe('inside');
      const outside: [string, Mail][] = [
        ['someone else', { to: [ana, client] }], ['someone else on Bcc', { to: [ana], bcc: [client] }], ['nobody yet', {}], ['a group, which can hold outsiders', { to: [ana, someone('all@acme.example', 'distributionList')] }], ['a name Outlook could not resolve', { to: [someone('ana@acme.example', 'other')] }],
        ['a look-alike domain', { to: [someone('x@acme.example.evil.example')] }], ['an address with no domain', { to: [someone('/o=Exchange/cn=ana')] }], ['a list that cannot be read', { to: [ana], cc: 'fails' }], ['an Outlook that cannot follow changes', { to: [ana], sets: [] }], ['a message that keeps nothing', { to: [ana], keeps: false }],
      ];
      for (const [why, m] of outside) expect(await message(m).fire(), why).toBe('all');
    });
    it('follows the recipients without asking Galley again, and leaves the signature alone when nothing changes', async () => {
      const x = message({ to: [ana] }); await x.fire(); x.m.cc = [client]; expect(await x.fire('onRecipientsChanged')).toBe('all'); x.m.bcc = [ben]; await x.fire('onRecipientsChanged'); x.m.cc = []; expect(await x.fire('onRecipientsChanged')).toBe('inside');
      expect(x.put).toEqual(['inside', 'all', 'inside']); expect(x.asked).toHaveLength(1);
      // A signature that is the same for everyone is never touched again, so nothing someone changed in it is lost.
      const same = message({ to: [ana], answer: { html: '<b>all</b>', text: 'all' } }); await same.fire(); same.m.to = [client]; await same.fire('onRecipientsChanged'); expect(same.put).toEqual(['all']);
    });
    it('notices a recipient who was added while the signature was on its way in', async () => { expect(await message({ to: [ana], during: (m) => { m.to = [ana, client]; } }).fire()).toBe('all'); });
    it('asks again for another From address, and forgets the version it kept before', async () => {
      const x = message({ to: [ana] }); await x.fire(); x.m.answer = { html: '<b>desk</b>', text: 'desk' }; expect(await x.fire('onFromChanged')).toBe('desk'); x.m.cc = [client]; await x.fire('onRecipientsChanged'); expect(x.put).toEqual(['inside', 'desk']); expect(x.asked).toHaveLength(2);
    });
  });
  it('names the client in plain words', () => { expect(['newOutlookWindows/PC', 'OutlookWebApp/OfficeOnline', 'Outlook/Mac', 'Outlook/PC', 'OutlookIOS/iOS', 'OutlookAndroid/Android', '<script>'].map(clientName)).toEqual(['New Outlook on Windows', 'Outlook on the web', 'Outlook on Mac', 'Classic Outlook on Windows', 'Outlook on iPhone or iPad', 'Outlook on Android', 'Outlook']); });
});
