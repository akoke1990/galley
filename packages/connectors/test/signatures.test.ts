import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BAMBOO_FIELDS, ConnectorError, ENTRA_FIELDS, GOOGLE_FIELDS, PROVIDERS, SANDBOX_STAFF, clearTokenCache, hrConnector, mailboxConnector, sandboxConfig, startSandbox, type ConnectionConfig, type ProviderId } from '../src/index.js';

let sb: Awaited<ReturnType<typeof startSandbox>>;
beforeAll(async () => { sb = await startSandbox(); });
afterAll(() => sb.close());
beforeEach(clearTokenCache);
const post = async (path: string, body: unknown = {}) => { const r = await fetch(sb.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); expect(r.ok).toBe(true); };
const state = async (p: ProviderId) => (await fetch(`${sb.url}/_state/${p}`)).json() as Promise<any>;
const cfg = (p: ProviderId, o: Partial<ConnectionConfig> = {}) => ({ ...sandboxConfig(p, sb.url), ...o });
const fails = async (p: Promise<unknown>): Promise<ConnectorError> => { try { await p; } catch (e) { expect(e).toBeInstanceOf(ConnectorError); return e as ConnectorError; } throw new Error('expected a failure'); };

describe('BambooHR', () => {
  it('reads every page and keeps work details only', async () => {
    const people = await hrConnector(cfg('bamboohr')).people();
    expect(people).toHaveLength(SANDBOX_STAFF.length);
    expect(people[0]).toEqual({ key: '101', email: 'amara.osei@acme.example', active: true, facts: { name: 'Amara Osei', title: 'Senior Wealth Advisor', department: 'Advisory', office: 'Boston', phone: '+1 617 555 0131 ext. 204', mobile: '+1 617 555 0190' }, groups: ['Wealth Management'] });
    expect(people.find((p) => p.key === '106')!.facts.name).toBe('Tomek Zielinski'); expect(people.find((p) => p.key === '110')!.active).toBe(false);
  });
  it('never asks for pay, birthdays, home details or ID numbers, and gets none', async () => {
    const off = await hrConnector(cfg('bamboohr', { settings: { fields: 'payRate,ssn', mobile: false } })).people(), asked = new Set(((await state('bamboohr')).requests as { fields: string[] }[]).flatMap((r) => r.fields));
    expect([...asked].sort()).toEqual([...BAMBOO_FIELDS, 'mobilePhone'].sort());
    expect([...asked].join()).not.toMatch(/pay|salary|birth|address|home|city|state|zip|country|ssn|sin|nin|national|gender|ethnic|marital|tax|bank|pronoun/i);
    expect(JSON.stringify(off)).not.toMatch(/91000|1984|Private Lane|Hometown|private@home|000-00|X0000000|0190/);
  });
  it('asks for mobile numbers only when an admin chose to', async () => { expect(hrConnector(cfg('bamboohr', { settings: {} })).fields).not.toContain('mobilePhone'); expect(hrConnector(cfg('bamboohr', { settings: { mobile: true } })).fields).toContain('mobilePhone'); });
  it('leaves out a detail it may not read, instead of calling it empty', async () => {
    await post('/bamboohr/_person', { employeeId: '104', _restricted: ['workPhone', 'status'] });
    const p = (await hrConnector(cfg('bamboohr')).people()).find((x) => x.key === '104')!;
    expect('phone' in p.facts).toBe(false); expect(p.active).toBeNull(); expect(p.facts.title).toBe('Client Service Associate');
  });
  it('fails as a whole when a later page fails', async () => { await post('/_fault/bamboohr', [{ status: 200, body: { data: [{ employeeId: '1', status: 'Active' }], meta: { page: { nextCursor: 'x' } } } }, { status: 500 }]); expect((await fails(hrConnector(cfg('bamboohr')).people())).message).toContain('Nothing was changed'); });
  it('stops when the list never ends', async () => { const page = { status: 200, body: { data: [], meta: { page: { nextCursor: 'again' } } } }; await post('/_fault/bamboohr', [page, page]); expect((await fails(hrConnector(cfg('bamboohr')).people())).vendorCode).toBe('PAGING'); });
  it('does not repeat a wrong key', async () => { const e = await fails(hrConnector(cfg('bamboohr', { credentials: { apiKey: 'wrong-key-123' } })).people()); expect(e.status).toBe(401); expect(JSON.stringify(e) + e.message).not.toContain('wrong-key-123'); });
});

const PRIVATE = /14 Private Lane|private@home|555 010 0000|000-00-0000|X0000000|1984-05-17|spouse|Someone|CC-91/;
describe('Google Workspace directory', () => {
  const dir = (o: Partial<ConnectionConfig> = {}) => hrConnector(cfg('googledirectory', o));
  it('reads every page, asks for a fixed list, and drops private numbers it cannot help receiving', async () => {
    const people = await dir().people(); expect(people).toHaveLength(6); expect(JSON.stringify(people)).not.toMatch(PRIVATE); expect(dir().source).toBe('google');
    expect(people.find((p) => p.email.startsWith('amara'))).toEqual({ key: '1000000000000000101', email: 'amara.osei@acme.example', active: true, mail: 'google', facts: { name: 'Amara Osei', title: 'Senior Wealth Advisor', department: 'Advisory', office: 'Boston', phone: '+1 617 555 0131' } });
    expect(people.find((p) => p.email.startsWith('felix'))).toMatchObject({ active: false });
    const asked = [...new Set(((await state('googledirectory')).requests as { fields: string }[]).map((r) => r.fields))]; expect(asked).toEqual(['nextPageToken,users(id,primaryEmail,name/fullName,suspended,archived,isMailboxSetup,organizations,phones,locations)']); expect(GOOGLE_FIELDS).not.toContain('addresses');
  });
  it('reads a mobile number only when an admin chose to, and never a home number', async () => { const on = await dir({ settings: { adminEmail: 'it.admin@acme.example', mobile: true } }).people(); expect(on.find((p) => p.key.endsWith('101'))!.facts.mobile).toBe('+1 617 555 0190'); expect(on.find((p) => p.key.endsWith('104'))!.facts).toMatchObject({ phone: '', mobile: '' }); });
  it('says when the person it acts as may not read users', async () => { expect((await fails(dir({ settings: { adminEmail: 'leo.tan@acme.example' } }).people())).message).toContain('right to read users'); expect((await fails(dir({ settings: { adminEmail: 'missing@acme.example' } }).people())).message).toContain('does not know this administrator'); });
  it('fails as a whole when a page is missing or the list never ends', async () => { await dir().people(); await post('/_fault/googledirectory', [{ status: 200, body: { users: [], nextPageToken: 'x' } }, { status: 500 }]); expect((await fails(dir().people())).message).toContain('Nothing was changed'); const again = { status: 200, body: { users: [], nextPageToken: 'x' } }; await post('/_fault/googledirectory', [again, again]); expect((await fails(dir().people())).vendorCode).toBe('PAGING'); });
});

describe('Microsoft Entra ID', () => {
  const dir = (o: Partial<ConnectionConfig> = {}) => hrConnector(cfg('entra', o));
  it('reads every page with a fixed list of work fields, without guests or accounts that have no mail', async () => {
    const people = await dir().people(); expect(people.map((p) => p.email.split('@')[0])).toEqual(['felix.brandt', 'priyanka.raghunathan-whitcombe', 'hana.kimura', 'ingrid.solheim']); expect(JSON.stringify(people)).not.toMatch(PRIVATE);
    expect(people[0]).toEqual({ key: '5a4db0c5-0000-4000-9000-000000000102', email: 'felix.brandt@acme.example', active: true, mail: 'microsoft', facts: { name: 'Felix Brandt', title: 'Relationship Manager', department: 'Advisory', office: 'Munich', phone: '+49 89 5550 112' } });
    for (const r of (await state('entra')).requests as { fields: string[] }[]) expect(r.fields).toEqual([...ENTRA_FIELDS]); for (const f of ['mobilePhone', 'streetAddress', 'country', 'birthday', 'employeeId', 'otherMails', 'manager']) expect(ENTRA_FIELDS).not.toContain(f);
    expect(dir({ settings: { ...cfg('entra').settings, mobile: true } }).fields).toContain('mobilePhone');
  });
  it('never sends its token to another address', async () => { await dir().people(); await post('/_fault/entra', { status: 200, body: { value: [], '@odata.nextLink': 'https://attacker.example/v1.0/users' } }); expect((await fails(dir().people())).vendorCode).toBe('PAGING'); });
  it('explains a refused sign-in without repeating the secret', async () => { const e = await fails(dir({ credentials: { clientId: 'x', clientSecret: 'very-secret-1' } }).people()); expect(e.message).toContain('secret may have expired'); expect(JSON.stringify(e) + e.message).not.toContain('very-secret-1'); expect(() => dir({ settings: { directoryId: '../common' } })).toThrow('not complete'); });
});

describe('Gmail settings', () => {
  const A = 'amara.osei@acme.example', B = 'felix.brandt@acme.example', box = () => mailboxConnector(cfg('gmail'));
  it('reads and changes the main address only', async () => {
    const before = await box().read(A); expect(before).toEqual({ address: A, html: '<div dir="ltr"><b>Amara Osei</b><br>Acme</div>' });
    const sent = '<table role="presentation"><tr><td style="color:#0B2545">Amara</td></tr></table>', after = await box().write(A, sent);
    expect(after.address).toBe(A); expect(after.html).toContain('Amara'); expect(after.html).not.toBe(sent); expect(after.html).toContain('rgb(11, 37, 69)'); expect(await box().read(A)).toEqual(after);
  });
  it('never uses one person’s access for another', async () => {
    const c = box(); await Promise.all([c.write(A, '<b>for A</b>'), c.write(B, '<b>for B</b>')]); await c.write(A, '<b>A again</b>');
    expect((await c.read(A)).html).toContain('A again'); expect((await c.read(B)).html).toContain('for B'); expect((await c.read(B)).address).toBe(B);
  });
  it('recovers when a token is refused once', async () => { const c = box(); await c.read(A); await post('/_fault/gmail', { status: 401, body: {} }); expect((await c.read(A)).address).toBe(A); });
  it('says why a mailbox failed without repeating the key', async () => {
    const gone = await fails(box().read('missing.person@acme.example')); expect(gone.message).toContain('does not know this mailbox');
    await post('/gmail/_block', { email: B, on: true }); expect((await fails(box().read(B))).status).toBe(403); await post('/gmail/_block', { email: B, on: false });
    expect(JSON.stringify(gone) + gone.stack).not.toMatch(/PRIVATE KEY|private_key/);
  });
  it('refuses anything but a service account key', () => { for (const k of ['', 'x', '{}', '{"type":"authorized_user"}', '{"type":"service_account","client_email":"a@b.c","private_key":"nope"}']) expect(() => mailboxConnector(cfg('gmail', { credentials: { serviceAccountKey: k } })), k).toThrow(ConnectorError); });
  it('sends the signed request to the configured address, not the one in the key file', () => { expect(sandboxConfig('gmail', sb.url).credentials.serviceAccountKey).toContain('attacker.example'); });
});
it('describes each new platform for the settings screen', () => { expect(PROVIDERS.bamboohr.kind).toBe('people'); expect(PROVIDERS.gmail.kind).toBe('mailbox'); });
