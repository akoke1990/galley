import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Companion, DialectId, Package } from '@galley/compiler';
import { SANDBOX_WP, assetConnector, clearTokenCache, cmsConnector, ConnectorError, emailConnector, reviewConnector, sandboxConfig, startSandbox, workConnector, type ConnectionConfig, type ProviderId } from '../src/index.js';

let sb: Awaited<ReturnType<typeof startSandbox>>, seq = 0;
beforeAll(async () => { sb = await startSandbox(); });
afterAll(() => sb.close());
beforeEach(clearTokenCache);
const post = async (path: string, body: unknown = {}) => { const r = await fetch(sb.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); expect(r.ok).toBe(true); return r.json() as Promise<any>; };
const state = async (p: ProviderId) => (await fetch(`${sb.url}/_state/${p}`)).json() as Promise<any>;
const cfg = (p: ProviderId, o: Partial<ConnectionConfig> = {}) => ({ ...sandboxConfig(p, sb.url), ...o });
const pkg = (target: DialectId, copy = 'Héllo & welcome', companions: Companion[] = []): Package => ({ target, subject: `Subject ${copy}`, preheader: 'Pre', text: 'Plain', companions, html: `<!DOCTYPE html>\n<html lang="en"><head><style>p{margin:0}</style></head><body style="margin:0">\n<p>${copy}</p>\n</body></html>\n` });
const fails = async (p: Promise<unknown>): Promise<ConnectorError> => { try { await p; } catch (e) { expect(e).toBeInstanceOf(ConnectorError); return e as ConnectorError; } throw new Error('expected a failure'); };
const EMAIL = ['sfmc', 'marketo', 'braze', 'ajo', 'eloqua', 'mailgun'] as const;

describe.each(EMAIL)('%s', (p) => {
  it('creates, reads back, updates in place and reads back again', async () => {
    const c = emailConnector(cfg(p)), name = `Campaign ${++seq}`;
    const made = await c.deploy({ name, package: pkg(p) });
    expect(made).toMatchObject({ status: 'created', externalId: expect.any(String) });
    const got = await c.read(made.externalId);
    // Mailgun allows only a plain, lower-case name.
    expect(got).toMatchObject({ name: p === 'mailgun' ? made.externalId : name, subject: 'Subject Héllo & welcome' });
    expect(got.html).toContain('<p>Héllo & welcome</p>');
    expect(got.html).toContain('<style>p{margin:0}</style>');
    const upd = await c.deploy({ name, package: pkg(p, 'Second'), externalId: made.externalId });
    expect(upd).toMatchObject({ status: 'updated', externalId: made.externalId });
    const again = await c.read(made.externalId);
    expect(again.subject).toBe('Subject Second');
    expect(again.html).toContain('<p>Second</p>');
    expect(again.html).not.toContain('Héllo');
    expect(JSON.stringify([made.requests, upd.requests])).not.toMatch(/secret|token=|client_id/i);
  });
  it('reports bad credentials without repeating them', async () => {
    const x = cfg(p), secret = 'wrong-secret-9f3';
    for (const k of Object.keys(x.credentials)) if (/secret|key|password/i.test(k)) x.credentials[k] = secret;
    const e = await fails(emailConnector(x).deploy({ name: 'X', package: pkg(p) }));
    expect(e.provider).toBe(p); expect(e.message).toMatch(/sign-in failed|Invalid API key/); expect(JSON.stringify(e) + e.message + e.stack).not.toContain(secret);
  });
  it('recovers when a cached token is revoked', async () => {
    const c = emailConnector(cfg(p)), { externalId } = await c.deploy({ name: `Token ${++seq}`, package: pkg(p) });
    await post(`/_expire/${p}`);
    expect((await c.read(externalId)).html).toContain('welcome');
  });
  it('fails on an unknown id', async () => { await fails(emailConnector(cfg(p)).read('99999999')); });
});

describe('vendor rules', () => {
  it('mailgun: a new version is saved but never made live, and the same content is stored once', async () => {
    const c = emailConnector(cfg('mailgun')), a = await c.deploy({ name: 'Spring Rates [ab12cd34]', package: pkg('mailgun') }); expect(a).toMatchObject({ externalId: 'spring-rates-ab12cd34', status: 'created' }); expect(a.notes![0]).toMatch(/first version is active in Mailgun at once/);
    const b = await c.deploy({ name: 'Spring Rates [ab12cd34]', package: pkg('mailgun', 'Second'), externalId: a.externalId }); expect(b.notes![0]).toMatch(/saved but not live/); await c.deploy({ name: 'x', package: pkg('mailgun', 'Second'), externalId: a.externalId });
    const t = (await state('mailgun')).items.find((x: any) => x.name === a.externalId); expect(t.versions.map((v: any) => v.active)).toEqual([true, false]); expect(t.versions[1].headers).toEqual({ Subject: 'Subject Second', From: 'Acme Global Financial <news@acme.example>' });
    expect([...a.requests, ...b.requests].every((r) => r.path.includes('/templates'))).toBe(true);
  });
  it('mailgun: a lost answer does not leave a copy, and an edited version is not hidden', async () => {
    const c = emailConnector(cfg('mailgun')), a = await c.deploy({ name: 'Lost', package: pkg('mailgun') }); expect(await c.deploy({ name: 'Lost', package: pkg('mailgun') })).toMatchObject({ externalId: a.externalId, status: 'updated', notes: [expect.stringMatching(/plain-text/)] });
    expect(await fails(c.deploy({ name: 'x', package: pkg('mailgun'), externalId: 'gone' }))).toMatchObject({ status: 404 });
  });
  it('mailgun: stops at the version limit with a reason', async () => {
    const c = emailConnector(cfg('mailgun')), { externalId } = await c.deploy({ name: 'Many', package: pkg('mailgun', '0') }); for (let i = 1; i < 40; i++) await c.deploy({ name: 'x', package: pkg('mailgun', String(i)), externalId });
    expect(await fails(c.deploy({ name: 'x', package: pkg('mailgun', 'one more'), externalId }))).toMatchObject({ vendorCode: 'TOO_MANY_VERSIONS', message: expect.stringMatching(/already has 40 versions/) });
  });
  it('mailgun: preflight checks the key and domain and says what templates leave out', async () => {
    expect(await emailConnector(cfg('mailgun')).preflight(pkg('mailgun'))).toMatchObject({ missing: [], notes: [expect.stringMatching(/first version.*active/), expect.stringMatching(/t:text=yes/)] }); expect(await fails(emailConnector(cfg('mailgun', { settings: { domain: 'other.example' } })).preflight(pkg('mailgun')))).toMatchObject({ status: 404 });
  });
  it('reuses a token instead of signing in on each call', async () => {
    const c = emailConnector(cfg('sfmc')), a = await c.deploy({ name: `Cache ${++seq}`, package: pkg('sfmc') }), b = await c.deploy({ name: `Cache ${++seq}`, package: pkg('sfmc') });
    expect([a, b].map((r) => r.requests.filter((q) => q.path.endsWith('/v2/token')).length)).toEqual([1, 0]);
  });
  it('sfmc: surfaces a duplicate name with its vendor code', async () => {
    const c = emailConnector(cfg('sfmc')); await c.deploy({ name: 'Twice', package: pkg('sfmc') });
    expect(await fails(c.deploy({ name: 'Twice', package: pkg('sfmc') }))).toMatchObject({ status: 409, vendorCode: '30004' });
  });
  it('marketo: follows the template, approve, email, content order and treats 200 with success:false as a failure', async () => {
    const c = emailConnector(cfg('marketo')), r = await c.deploy({ name: 'Flow', package: pkg('marketo') });
    expect(r.requests.map((q) => q.path.replace(/^.*\/(v1|identity)\//, '').replace(/\d+/g, 'N'))).toEqual(['oauth/token', 'emailTemplates.json', 'emailTemplate/N/approveDraft.json', 'emails.json', 'email/N/content/galleyBody.json']);
    expect(await fails(c.deploy({ name: 'Flow', package: pkg('marketo') }))).toMatchObject({ status: 200, vendorCode: '709' });
  });
  it('marketo: blocks a deploy until the script token exists and matches', async () => {
    const name = 'galley_dyn_1_wealth', body = '#if($convert.toNumber($lead.Assets) >= 1000000)A#{else}B#end', c = emailConnector(cfg('marketo'));
    const p = pkg('marketo', `{{my.${name}}}`, [{ kind: 'script_token', name, body, fields: ['Assets'] }]), before = (await state('marketo')).items.length;
    const e = await fails(c.deploy({ name: 'Dynamic', package: p }));
    expect(e).toMatchObject({ vendorCode: 'MISSING_DEPENDENCY', missing: [{ kind: 'script_token', name, body }] });
    expect((await state('marketo')).items).toHaveLength(before);
    await post('/_provision/marketo', { collection: 'tokens', item: { name, type: 'script text', value: 'old' } });
    expect((await c.preflight(p)).missing).toMatchObject([{ kind: 'script_token_outdated' }]);
    await post('/_provision/marketo', { collection: 'tokens', item: { name, type: 'script text', value: body } });
    expect((await c.preflight(p)).missing).toEqual([]);
    expect((await c.deploy({ name: 'Dynamic', package: p })).status).toBe('created');
  });
  it('marketo: the token API refuses script tokens', async () => {
    const { access_token } = await (await fetch(`${sb.url}/marketo/identity/oauth/token?client_id=sandbox-client&client_secret=sandbox-secret-value`)).json() as any;
    const r = await fetch(`${sb.url}/marketo/rest/asset/v1/folder/1/tokens.json`, { method: 'POST', headers: { authorization: `Bearer ${access_token}` }, body: new URLSearchParams({ name: 'x', type: 'script', value: 'y' }) });
    expect(await r.json()).toMatchObject({ success: false, errors: [{ code: '709' }] });
  });
  it('eloqua: checks companions, swaps in the asset id, and keeps settings on update', async () => {
    const rules = [{ name: 'HNW', condition: { match: 'all' as const, predicates: [{ attribute: 'assets', op: 'gte' as const, value: 1 }] }, html: '<p>H</p>' }];
    const p = pkg('eloqua', '<span elqid="GALLEY_DC_d1" elqtype="DynamicContent"></span>', [{ kind: 'dynamic_content', name: 'galley_d1', placeholder: 'GALLEY_DC_d1', rules, defaultHtml: '<p>D</p>' }, { kind: 'field_merge', name: 'galley_first_name', field: 'first_name', fallback: 'friend' }]), c = emailConnector(cfg('eloqua'));
    expect((await fails(c.deploy({ name: 'E', package: p }))).missing?.map((m) => m.kind)).toEqual(['dynamic_content', 'field_merge']);
    const made = await post('/_provision/eloqua', { collection: 'dynamicContents', item: { name: 'galley_d1', defaultContentSection: { contentHtml: '<p>D</p>' }, rules: [{ name: 'HNW', contentSection: { contentHtml: '<p>H</p>' } }] } });
    await post('/_provision/eloqua', { collection: 'fieldMerges', item: { name: 'galley_first_name', defaultValue: 'there' } });
    expect((await c.preflight(p)).missing.map((m) => m.kind)).toEqual(['field_merge_outdated']);
    await post('/_provision/eloqua', { collection: 'fieldMerges', item: { name: 'galley_first_name', defaultValue: 'friend' } });
    const r = await c.deploy({ name: 'E', package: p });
    expect((await c.read(r.externalId)).html).toContain(`elqid="${made.id}"`);
    await c.deploy({ name: 'E2', package: pkg('eloqua'), externalId: r.externalId });
    expect((await state('eloqua')).items.find((x: any) => x.id === r.externalId)).toMatchObject({ name: 'E2', emailGroupId: '1' });
  });
  it('ajo: sends no Accept header on writes, and the sandbox rejects one', async () => {
    const { access_token } = await (await fetch(`${sb.url}/ajo/ims/token/v3`, { method: 'POST', body: new URLSearchParams({ client_id: 'sandbox-client', client_secret: 'sandbox-secret-value', grant_type: 'client_credentials' }) })).json() as any;
    const r = await fetch(`${sb.url}/ajo/ajo/content/templates/`, { method: 'POST', headers: { authorization: `Bearer ${access_token}`, 'x-api-key': 'k', 'x-gw-ims-org-id': 'SANDBOX@AdobeOrg', 'x-sandbox-name': 'dev', 'content-type': 'application/vnd.adobe.ajo.template.v1+json' }, body: '{"name":"x","templateType":"content"}' });
    expect(r.status).toBe(406);
  });
  it('ajo: reports 409 when two updates race on the same version', async () => {
    const c = emailConnector(cfg('ajo')), { externalId } = await c.deploy({ name: 'V', package: pkg('ajo') });
    const [a, b] = await Promise.allSettled([c.deploy({ name: 'A', package: pkg('ajo'), externalId }), c.deploy({ name: 'B', package: pkg('ajo'), externalId })]);
    const lost = [a, b].filter((x) => x.status === 'rejected');
    expect(lost.length).toBeLessThanOrEqual(1);
    for (const l of lost) expect((l as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
  });
  it('braze: explains a blank subject, and stops an oversized body before sending', async () => {
    const c = emailConnector(cfg('braze'));
    expect((await fails(c.deploy({ name: 'B', package: { ...pkg('braze'), subject: '' } }))).message).toContain('Subject cannot be blank');
    expect(await fails(c.deploy({ name: 'B', package: pkg('braze', 'x'.repeat(410 * 1024)) }))).toMatchObject({ vendorCode: 'TOO_LARGE' });
  });
});

describe('transport', () => {
  const limited = (after: string) => ({ status: 429, headers: { 'retry-after': after }, body: { message: 'Slow down' } });
  it('waits for Retry-After, then succeeds', async () => {
    await post('/_fault/braze', limited('1'));
    const t = Date.now(), r = await emailConnector(cfg('braze')).deploy({ name: 'R', package: pkg('braze') });
    expect(Date.now() - t).toBeGreaterThanOrEqual(990); expect(r.requests.map((q) => q.status)).toEqual([429, 201]);
  });
  it('gives up at once when the wait is over the cap', async () => {
    await post('/_fault/braze', limited('600'));
    expect(await fails(emailConnector(cfg('braze')).read('x'))).toMatchObject({ status: 429 });
  });
  it('does not call it a deploy when the platform won’t say what it saved', async () => {
    await post('/_fault/braze', { status: 201, body: { message: 'success' } });
    expect(await fails(emailConnector(cfg('braze')).deploy({ name: 'No ID', package: pkg('braze') }))).toMatchObject({ vendorCode: 'NO_ID' });
  });
  it('times out', async () => {
    await post('/_fault/braze', { status: 200, delayMs: 400 });
    expect(await fails(emailConnector(cfg('braze', { settings: { timeoutMs: 100 } })).read('x'))).toMatchObject({ vendorCode: 'TIMEOUT' });
  });
  it('does not follow redirects with credentials', async () => {
    let hits = 0;
    const evil = http.createServer((_q, r) => { hits++; r.end('{}'); }).listen(0, '127.0.0.1');
    await new Promise((ok) => evil.once('listening', ok));
    await post('/_fault/braze', { status: 302, headers: { location: `http://127.0.0.1:${(evil.address() as AddressInfo).port}/` } });
    expect(await fails(emailConnector(cfg('braze')).read('x'))).toMatchObject({ vendorCode: 'REDIRECT' });
    expect(hits).toBe(0); evil.close();
  });
  it('requires https away from this machine, and complete settings', async () => {
    expect((await fails(emailConnector(cfg('braze', { baseUrl: 'http://rest.braze.example' })).read('x'))).message).toMatch(/https/);
    expect(() => emailConnector(cfg('marketo', { settings: {} }))).toThrow(/Program or folder ID/);
    expect(() => emailConnector(cfg('asana'))).toThrow(/cannot be used as the email connection/);
  });
});

describe.each([['workfront', 'WF-1001', 'notes'], ['asana', '1200000000001', 'stories']] as const)('%s', (p, id, list) => {
  it('reads a brief, posts a comment, and reports a missing task', async () => {
    const c = workConnector(cfg(p)), b = await c.getBrief(id);
    expect(b).toMatchObject({ id, title: expect.any(String) }); expect(b.text).toContain('https://www.acme.example/');
    await c.comment(id, 'Draft ready & waiting');
    expect(JSON.stringify((await state(p))[list])).toContain('Draft ready & waiting');
    expect(await fails(c.getBrief('nope'))).toMatchObject({ status: 404 });
  });
  it('rejects bad credentials', async () => { const x = cfg(p); for (const k in x.credentials) x.credentials[k] = 'wrong-value'; await fails(workConnector(x).getBrief(id)); });
});

describe('veeva', () => {
  const pdf = new TextEncoder().encode('%PDF-1.7 test');
  it('submits a proof and follows it to approval', async () => {
    const c = reviewConnector(cfg('veeva')), { externalId } = await c.submit({ name: 'Proof', pdf });
    expect(await c.status(externalId)).toEqual({ state: 'Draft', approved: false });
    await post(`/veeva/_advance/${externalId}`); await post('/_expire/veeva');
    expect(await c.status(externalId)).toEqual({ state: 'In Review', approved: false });
    await post(`/veeva/_advance/${externalId}`);
    expect(await c.status(externalId)).toEqual({ state: 'Approved for Production', approved: true });
  });
  it('treats FAILURE bodies as errors and checks the Vault', async () => {
    expect(await fails(reviewConnector(cfg('veeva')).submit({ name: 'Bad', pdf: new Uint8Array([1]) }))).toMatchObject({ vendorCode: 'INVALID_DATA' });
    expect(await fails(reviewConnector(cfg('veeva')).status('424242'))).toMatchObject({ vendorCode: 'INVALID_DATA' });
    clearTokenCache();
    expect(await fails(reviewConnector(cfg('veeva', { settings: { vaultId: '9' } })).status('1'))).toMatchObject({ vendorCode: 'WRONG_VAULT' });
  });
});

describe('aem', () => {
  it('browses folders page by page and fetches the original picture', async () => {
    const c = assetConnector(cfg('aem')); expect((await c.browse('/')).folders).toEqual([{ name: 'acme', path: 'acme' }]);
    const one = await c.browse('acme/branches'), two = await c.browse(one.next!); expect([...one.images, ...two.images].map((i) => i.title)).toEqual(['Branch at dawn', 'Branch at noon']); expect([two.path, two.next]).toEqual(['acme/branches', undefined]);
    const file = await c.fetch(two.images[0]!.path); expect(file.name).toBe('branch-at-noon.png'); expect(file.body.subarray(1, 4).toString()).toBe('PNG');
  });
  it('stays inside its folder and host, and hides the token', async () => {
    const c = assetConnector(cfg('aem')); await fails(c.browse('acme/../../secrets')); await fails(c.browse('next:https://elsewhere.example/aem/api/assets/x.json')); await fails(c.browse(`next:${sb.url}/braze/templates`));
    expect((await fails(c.fetch('acme/none.png'))).status).toBe(404); expect((await fails(c.fetch('acme/branches'))).message).toMatch(/not a picture/);
    expect((await assetConnector(cfg('aem', { settings: { rootFolder: '/acme/seasons' } })).browse('/')).images.map((i) => i.title)).toEqual(['Winter hills']);
    expect((await fails(assetConnector(cfg('aem', { credentials: { accessToken: 'wrong-token-value' } })).browse('/'))).message).not.toContain('wrong-token-value');
  });
});

describe('wordpress', () => {
  const page = (copy = 'It\'s [new]') => ({ title: 'Page', description: '', lang: 'en', html: `<div class="galley-page"><style>.a{b:c}</style><p>${copy}</p><img src="https://img.example/a.png" alt="a"><form></form></div>` }), wp = (user = 'editor') => cmsConnector(cfg('wordpress', { credentials: { username: user, applicationPassword: SANDBOX_WP.password } })), items = async () => (await state('wordpress')).items as any[];
  const set = (id: string, x: object) => fetch(`${sb.url}/wordpress/?rest_route=/wp/v2/pages/${id}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`editor:${SANDBOX_WP.password}`).toString('base64')}` }, body: JSON.stringify(x) });
  it('saves a draft, updates it in place, and never names a status on update', async () => {
    const a = await wp().deploy({ name: 'x', page: page() }); expect(a).toMatchObject({ status: 'created', url: expect.stringMatching(/wp-admin\/post\.php\?post=\d+&action=edit$/) }); expect(a.notes!.join()).toMatch(/https:\/\/img\.example/); expect((await wp().read(a.externalId))).toMatchObject({ status: 'draft', html: expect.stringContaining('It&#39;s &#91;new&#93;') });
    await set(a.externalId, { status: 'pending' }); expect((await wp().deploy({ name: 'x', page: page('Two'), externalId: a.externalId })).externalId).toBe(a.externalId); expect((await wp().read(a.externalId)).status).toBe('pending');
  });
  it('leaves a live page alone', async () => { const a = await wp().deploy({ name: 'x', page: page('One') }); await set(a.externalId, { status: 'publish' }); const b = await wp().deploy({ name: 'x', page: page('Two'), externalId: a.externalId }); expect(b.externalId).not.toBe(a.externalId); expect(b.notes![0]).toMatch(/live in WordPress/); expect((await wp().read(a.externalId)).html).toContain('One'); });
  it('refuses a user whose pages would lose their styles, before saving', async () => { await wp().deploy({ name: 'x', page: page() }); const n = (await items()).length; for (const u of ['limited', 'locked', 'author']) { await fails(wp(u).preflight(page())); await fails(wp(u).deploy({ name: 'x', page: page() })); } expect((await items()).length).toBe(n); });
  it('reports markup that went missing and keeps the page ID for the next try', async () => {
    // Stands in for a security plugin that edits what is saved.
    const real = http.createServer(async (q, r) => { const chunks: Buffer[] = []; for await (const c of q) chunks.push(c as Buffer); const body = Buffer.concat(chunks).toString().replace(/<form><\/form>/, ''); const x = await fetch(sb.url + q.url, { method: q.method!, headers: { authorization: q.headers.authorization!, 'content-type': 'application/json' }, ...(body ? { body } : {}) }); r.writeHead(x.status, { 'content-type': 'application/json' }); r.end(await x.text()); });
    await new Promise<void>((ok) => real.listen(0, '127.0.0.1', ok)); try { const e = await fails(cmsConnector(cfg('wordpress', { baseUrl: `http://127.0.0.1:${(real.address() as AddressInfo).port}/wordpress` })).deploy({ name: 'x', page: page() })); expect(e).toMatchObject({ vendorCode: 'MARKUP_CHANGED', externalId: expect.stringMatching(/^\d+$/), message: expect.stringMatching(/It removed: form/) }); } finally { real.close(); }
  });
});
