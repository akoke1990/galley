import { crc32, deflateSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import type { ConnectionConfig, ProviderId } from '../types.js';
import { SANDBOX_SSO, idpRoutes } from './idp.js';
import {
  ENTRA_CREDENTIALS, GOOGLE_ADMIN, SANDBOX_ENTRA, SANDBOX_OKTA, SANDBOX_RIPPLING, SANDBOX_WORKDAY,
  entraRoutes, googleDirectoryRoutes, oktaRoutes, ripplingRoutes, workdayRoutes,
} from './directories.js';
import { HR_CREDENTIALS, hrRoutes, mailKey, mailRoutes } from './signatures.js';
import { SANDBOX_MAILGUN, mailgunRoutes } from './mailgun.js';
import { mcpRoutes } from './mcp.js';
import { SANDBOX_WP, wordpressRoutes } from './wordpress.js';
import {
  SANDBOX_ECOSYSTEM, eoaRoutes, jiraRoutes, klaviyoRoutes,
  linearRoutes, litmusRoutes, postmarkRoutes, resendRoutes, sandboxResults, slackRoutes, smtpRoutes, teamsRoutes,
} from './ecosystem.js';

/** Local stand-ins for each vendor, built from their public docs. They check auth, content types and versions as documented. */
type Obj = Record<string, any>;
interface State { tokens: Set<string>; items: Map<string, Obj>; extra: Record<string, Obj[]>; faults: { status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number }[]; next: number }
const IDS: ProviderId[] = [
  'sfmc', 'marketo', 'braze', 'ajo', 'eloqua', 'veeva', 'workfront', 'asana', 'aem',
  'bamboohr', 'googledirectory', 'entra', 'workday', 'rippling', 'okta', 'gmail', 'mailgun', 'wordpress',
  'klaviyo', 'resend', 'postmark', 'smtp',
  'jira', 'linear', 'slack', 'teams', 'litmus', 'eoa',
];
const CREDS = { clientId: 'sandbox-client', clientSecret: 'sandbox-secret-value' };
const BRAZE_KEY = 'sandbox-braze-key', ASANA_TOKEN = 'sandbox-asana-token', AEM_TOKEN = 'sandbox-aem-token', LOGIN = { site: 'AcmeSandbox', username: 'sandbox.user', password: 'sandbox-password' };
const AJO_TYPE = 'application/vnd.adobe.ajo.template.v1+json', ORG = 'SANDBOX@AdobeOrg';

export function sandboxConfig(provider: ProviderId, baseUrl: string): ConnectionConfig {
  const root = baseUrl.replace(/\/+$/, ''), base = `${root}/${provider}`;
  const urlOverride: Partial<Record<ProviderId, string>> = { slack: `${base}/webhook`, teams: `${base}/webhook` };
  const settings: Record<ProviderId, Record<string, unknown>> = {
    sfmc: { categoryId: 10 }, marketo: { folderId: 1017, folderType: 'Program', templateFolderId: 15, fromName: 'Acme Global Financial', fromEmail: 'news@acme.example' }, braze: { tags: ['Galley'] }, ajo: { orgId: ORG, sandboxName: 'dev' },
    eloqua: { emailGroupId: 1, emailHeaderId: 1, emailFooterId: 1, encodingId: 1 }, veeva: { vaultId: '1776' }, workfront: {}, asana: {}, aem: {}, bamboohr: { mobile: true }, googledirectory: { adminEmail: GOOGLE_ADMIN }, entra: { directoryId: SANDBOX_ENTRA.directoryId }, workday: { tenant: SANDBOX_WORKDAY.tenant, mobile: true }, rippling: { mobile: true }, okta: {}, gmail: {}, mailgun: { domain: SANDBOX_MAILGUN.domain, from: 'Acme Global Financial <news@acme.example>' }, wordpress: {},
    klaviyo: {},
    resend: { from: 'Acme Global Financial <news@acme.example>' },
    postmark: { from: 'Acme Global Financial <news@acme.example>' },
    smtp: { from: 'Acme Global Financial <news@acme.example>' },
    jira: {},
    linear: {},
    slack: {},
    teams: {},
    litmus: {},
    eoa: {},
  };
  const credentials: Record<ProviderId, Record<string, string>> = {
    sfmc: CREDS, marketo: CREDS, braze: { apiKey: BRAZE_KEY }, ajo: CREDS, eloqua: { ...CREDS, ...LOGIN }, veeva: { username: LOGIN.username, password: LOGIN.password }, workfront: CREDS, asana: { accessToken: ASANA_TOKEN }, aem: { accessToken: AEM_TOKEN }, bamboohr: HR_CREDENTIALS, entra: ENTRA_CREDENTIALS, workday: { accessToken: SANDBOX_WORKDAY.accessToken }, rippling: { apiToken: SANDBOX_RIPPLING.apiToken }, okta: { apiToken: SANDBOX_OKTA.apiToken }, googledirectory: provider === 'googledirectory' ? { serviceAccountKey: mailKey() } : {}, gmail: provider === 'gmail' ? { serviceAccountKey: mailKey() } : {}, mailgun: { apiKey: SANDBOX_MAILGUN.key }, wordpress: { username: 'editor', applicationPassword: SANDBOX_WP.password },
    klaviyo: { apiKey: SANDBOX_ECOSYSTEM.klaviyoKey },
    resend: { apiKey: SANDBOX_ECOSYSTEM.resendKey },
    postmark: { serverToken: SANDBOX_ECOSYSTEM.postmarkServerToken },
    smtp: { apiKey: SANDBOX_ECOSYSTEM.smtpKey },
    jira: { email: SANDBOX_ECOSYSTEM.jiraEmail, apiToken: SANDBOX_ECOSYSTEM.jiraToken },
    linear: { apiKey: SANDBOX_ECOSYSTEM.linearKey },
    slack: {},
    teams: {},
    litmus: { apiKey: SANDBOX_ECOSYSTEM.litmusKey },
    eoa: { apiKey: SANDBOX_ECOSYSTEM.eoaKey, password: SANDBOX_ECOSYSTEM.eoaPassword },
  };
  const auth: Partial<Record<ProviderId, string>> = { sfmc: `${base}/auth`, marketo: `${base}/identity`, ajo: base, eloqua: base, workfront: base, gmail: base, googledirectory: base, entra: base };
  return { provider, baseUrl: urlOverride[provider] ?? base, ...(auth[provider] ? { authUrl: auth[provider] } : {}), credentials: { ...credentials[provider] }, settings: { ...settings[provider] } };
}

const BRIEF = `Campaign: Year-End Planning Review
Goal: get existing wealth management clients to book a planning review with their advisor before the end of the quarter.
Audience: High Net Worth, Mass Affluent and Standard clients in the United States.

Key messages
- A year-end review covers cash needs, tax-aware giving and beneficiary updates.
- Reviews take about 45 minutes, by video or in a branch.
- High Net Worth clients meet with their dedicated advisor and an estate specialist.

Subject line idea: Your year-end planning review
Call to action: Book your planning review
Link: https://www.acme.example/planning-review
Tracking: utm_campaign=year-end-review
Tone: calm, specific and plain. Do not predict or promise investment results.`;
const RETIRE = `Campaign: Retirement Income Workshop
Goal: invite clients within ten years of retirement to a free online workshop.
Date: February 11, 2027, 12:00 pm Eastern. 40 minutes plus questions.

What it covers
- Turning savings into monthly income
- When to claim Social Security
- How to plan for health care costs

Call to action: Save your seat
Link: https://www.acme.example/workshops/retirement-income
Tracking: utm_campaign=retirement-workshop
Tone: warm and practical. No performance claims.`;

/** A plain two-band picture, so the sandbox needs no image files. */
function picture(w: number, h: number, top: number[], bottom: number[]): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = y + Math.sin(x / 60) * 24 < h * 0.6 ? top : bottom, o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = c[0]!; raw[o + 1] = c[1]!; raw[o + 2] = c[2]!; }
  const chunk = (type: string, data: Buffer) => { const b = Buffer.alloc(data.length + 12); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, data.length + 8)), data.length + 8); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const DAM: Record<string, { title: string; colors: [number[], number[]] }[]> = { 'acme/branches': [{ title: 'Branch at dawn', colors: [[255, 208, 184], [43, 74, 203]] }, { title: 'Branch at noon', colors: [[219, 229, 255], [142, 163, 240]] }], 'acme/seasons': [{ title: 'Winter hills', colors: [[238, 241, 248], [27, 31, 59]] }] };
const fileOf = (title: string) => `${title.toLowerCase().replaceAll(' ', '-')}.png`;

export async function startSandbox(opt: { port?: number; host?: string } = {}): Promise<{ url: string; close(): Promise<void> }> {
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024 });
  await app.register(formbody);
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024 } });
  app.addContentTypeParser(AJO_TYPE, { parseAs: 'string' }, (_r, body, done) => { try { done(null, JSON.parse(body as string)); } catch (e) { done(e as Error); } });
  const state = Object.fromEntries(IDS.map((p) => [p, { tokens: new Set(), items: new Map(), extra: {}, faults: [], next: 100 }])) as unknown as Record<ProviderId, State>;
  state.workfront.items.set('WF-1001', { ID: 'WF-1001', name: 'Year-End Planning Review email', description: BRIEF, parameterValues: { 'DE:Business Unit': 'Wealth Management', 'DE:Due Date': '2027-01-15' } });
  state.asana.items.set('1200000000001', { gid: '1200000000001', name: 'Retirement Income Workshop invite', notes: RETIRE, permalink_url: 'https://app.asana.example/0/1/1200000000001' });

  const token = (st: State) => { const t = `sbx_${randomUUID()}`; st.tokens.add(t); return t; };
  const bearer = (st: State, r: FastifyRequest) => st.tokens.has((r.headers.authorization ?? '').replace(/^Bearer /, ''));
  const parts = async (r: FastifyRequest) => { const out: Obj = {}; for await (const p of r.parts()) out[p.fieldname] = p.type === 'file' ? { filename: p.filename, data: await p.toBuffer() } : p.value; return out; };
  const vendor = (p: ProviderId, routes: (a: FastifyInstance, st: State) => void) => app.register(async (a) => {
    const st = state[p];
    a.addHook('onRequest', async (_r, rep) => {
      const f = st.faults.shift();
      if (!f) return;
      if (f.delayMs) await new Promise((ok) => setTimeout(ok, f.delayMs));
      return rep.code(f.status).headers(f.headers ?? {}).send(f.body ?? {});
    });
    routes(a, st);
  }, { prefix: `/${p}` });

  for (const [flavor, prefix] of Object.entries(SANDBOX_SSO.paths)) await app.register(idpRoutes, { prefix, flavor: flavor as keyof typeof SANDBOX_SSO.paths });
  await app.register(mcpRoutes);

  // Test controls
  type P = { Params: { provider: ProviderId } };
  app.get<P>('/_state/:provider', async (r) => { const st = state[r.params.provider]; return { items: [...st.items.values()].map((x) => (x.file ? { ...x, file: { filename: x.file.filename, bytes: x.file.data.length } } : x)), ...st.extra }; });
  app.post<P>('/_fault/:provider', async (r) => { state[r.params.provider].faults.push(...([r.body].flat() as State['faults'])); return { ok: true }; });
  app.post<P>('/_expire/:provider', async (r) => { state[r.params.provider].tokens.clear(); return { ok: true }; });
  /** Body: { collection: 'tokens' | 'dynamicContents' | 'fieldMerges', item }. Stands in for a person setting the asset up in the vendor's UI. */
  app.post<P>('/_provision/:provider', async (r) => { const { collection, item } = r.body as { collection: string; item: Obj }, st = state[r.params.provider], list = (st.extra[collection] ??= []), i = list.findIndex((x) => x.name === item.name), full = { id: i >= 0 ? list[i]!.id : String(st.next++), ...item }; if (i >= 0) list[i] = full; else list.push(full); return full; });

  vendor('mailgun', mailgunRoutes);
  vendor('wordpress', wordpressRoutes);

  vendor('sfmc', (a, st) => {
    a.post('/auth/v2/token', async (r, rep) => { const b = r.body as Obj; return b.client_id === CREDS.clientId && b.client_secret === CREDS.clientSecret ? { access_token: token(st), token_type: 'Bearer', expires_in: 1080 } : rep.code(401).send({ error: 'invalid_client', error_description: 'Invalid client ID. Use the client ID in Marketing Cloud Installed Packages.' }); });
    const guard = (r: FastifyRequest, rep: FastifyReply) => bearer(st, r) || (rep.code(401).send({ message: 'Not Authorized', errorcode: 40004 }), false);
    const save = (r: FastifyRequest, rep: FastifyReply, id?: string) => {
      const b = r.body as Obj;
      if (!b.name || !b.assetType?.id) return rep.code(400).send({ message: 'Validation failed: name and assetType are required.', errorcode: 10006 });
      if ([...st.items.values()].some((x) => x.name === b.name && String(x.id) !== id)) return rep.code(409).send({ message: `Asset names within a category must be unique. "${b.name}" is taken.`, errorcode: 30004 });
      const item = { ...b, id: id ? Number(id) : st.next++, status: { id: 1, name: 'Draft' } };
      st.items.set(String(item.id), item);
      return rep.code(id ? 200 : 201).send(item);
    };
    a.post('/asset/v1/content/assets', async (r, rep) => { if (guard(r, rep)) return save(r, rep); return rep; });
    a.get('/asset/v1/content/assets', async (r, rep) => { if (!guard(r, rep)) return rep; const size = Number((r.query as Obj).$pagesize ?? 50); return { count: st.items.size, page: 1, pageSize: size, links: {}, items: [...st.items.values()].slice(0, size) }; });
    a.put<{ Params: { id: string } }>('/asset/v1/content/assets/:id', async (r, rep) => { if (!guard(r, rep)) return rep; return st.items.has(r.params.id) ? save(r, rep, r.params.id) : rep.code(404).send({ message: 'Asset not found', errorcode: 10003 }); });
    a.get<{ Params: { id: string } }>('/asset/v1/content/assets/:id', async (r, rep) => { if (!guard(r, rep)) return rep; return st.items.get(r.params.id) ?? rep.code(404).send({ message: 'Asset not found', errorcode: 10003 }); });
  });

  vendor('marketo', (a, st) => {
    const ok = (...result: unknown[]) => ({ success: true, errors: [], warnings: [], requestId: randomUUID(), result }), err = (code: string, message: string) => ({ success: false, requestId: randomUUID(), errors: [{ code, message }] });
    a.route({ method: ['GET', 'POST'], url: '/identity/oauth/token', handler: async (r, rep) => { const q = r.query as Obj; return q.client_id === CREDS.clientId && q.client_secret === CREDS.clientSecret ? { access_token: token(st), token_type: 'bearer', expires_in: 3599, scope: 'sandbox' } : rep.code(401).send({ error: 'unauthorized', error_description: 'No client with requested id' }); } });
    const templates = new Map<string, Obj>();
    a.register(async (x) => {
      x.addHook('preHandler', async (r, rep) => { if (!bearer(st, r)) return rep.send(err('601', 'Access token invalid')); if (r.method === 'POST' && /json/.test(r.headers['content-type'] ?? '')) return rep.send(err('609', 'Invalid content type. Use form encoding.')); });
      const editable = (h: string) => /class="[^"]*mktEditable[^"]*"/.test(h) && /id="[^"]+"/.test(h);
      const upload = async (r: FastifyRequest) => { if (!r.isMultipart()) return err('1003', 'content must be sent as multipart/form-data'); const b = await parts(r); if (!b.content?.filename) return err('701', 'content cannot be blank'); return { ...b, html: b.content.data.toString('utf8') } as Obj; };
      x.post('/emailTemplates.json', async (r) => { const b: Obj = await upload(r); if (b.errors) return b; if (!editable(b.html)) return err('709', 'Template needs an element with class mktEditable and an id'); if ([...templates.values()].some((t) => t.name === b.name)) return err('709', 'Template name must be unique'); const t = { id: st.next++, name: b.name, status: 'draft', html: b.html }; templates.set(String(t.id), t); return ok({ id: t.id, name: t.name, status: t.status }); });
      type I = { Params: { id: string; key: string } };
      x.post<I>('/emailTemplate/:id/content.json', async (r) => { const t = templates.get(r.params.id); if (!t) return err('702', 'Template not found'); const b: Obj = await upload(r); if (b.errors) return b; t.html = b.html; t.status = 'draft'; return ok({ id: t.id }); });
      x.post<I>('/emailTemplate/:id/approveDraft.json', async (r) => { const t = templates.get(r.params.id); if (!t) return err('702', 'Template not found'); t.status = 'approved'; return ok({ id: t.id, status: 'approved' }); });
      x.post('/emails.json', async (r) => { const b = r.body as Obj, t = templates.get(b.template); for (const k of ['name', 'folder', 'template', 'fromName', 'fromEmail']) if (!b[k]) return err('701', `${k} cannot be blank`); if (t?.status !== 'approved') return err('709', 'Template must be approved'); if ([...st.items.values()].some((e) => e.name === b.name)) return err('709', 'Email name must be unique'); const e = { id: st.next++, name: b.name, status: 'draft', template: t.id, folder: JSON.parse(b.folder), subject: { type: 'Text', value: b.subject }, content: {} as Obj }; st.items.set(String(e.id), e); return ok(e); });
      const email = (id: string) => st.items.get(id);
      x.get('/emails.json', async (r) => (st.items.size ? ok(...[...st.items.values()].slice(0, Number((r.query as Obj).maxReturn ?? 20))) : { success: true, errors: [], warnings: ['No assets found for the given search criteria.'], requestId: randomUUID() }));
      x.get<I>('/email/:id.json', async (r) => { const e = email(r.params.id); return e ? ok(e) : err('702', 'Email not found'); });
      x.get<I>('/email/:id/fullContent.json', async (r) => { const e = email(r.params.id); return e ? ok({ id: e.id, status: e.status, content: templates.get(String(e.template))!.html.replace(/(<div class="mktEditable" id="([^"]+)">)(<\/div>)/, (_m: string, o: string, k: string, z: string) => o + (e.content[k] ?? '') + z) }) : err('702', 'Email not found'); });
      x.post<I>('/email/:id/content.json', async (r) => { const e = email(r.params.id), b = r.body as Obj; if (!e) return err('702', 'Email not found'); if (b.subject) e.subject = JSON.parse(b.subject); return ok({ id: e.id }); });
      x.post<I>('/email/:id/content/:key.json', async (r) => { const e = email(r.params.id), b = r.body as Obj; if (!e) return err('702', 'Email not found'); if (!templates.get(String(e.template))!.html.includes(`id="${r.params.key}"`)) return err('709', 'No such editable section'); if (b.type !== 'Text') return err('709', 'Unsupported content type'); if (/<script/i.test(b.value)) return err('709', 'Script tags are not allowed'); e.content[r.params.key] = b.value; return ok({ id: e.id }); });
      x.get<I>('/folder/:id/tokens.json', async () => ok({ folder: { value: 1017 }, tokens: st.extra.tokens ?? [] }));
      x.post<I>('/folder/:id/tokens.json', async (r) => { const b = r.body as Obj; if (/script/i.test(b.type)) return err('709', 'Token type not supported'); (st.extra.tokens ??= []).push({ name: b.name, type: b.type, value: b.value }); return ok({}); });
    }, { prefix: '/rest/asset/v1' });
  });

  vendor('braze', (a, st) => {
    a.addHook('preHandler', async (r, rep) => { if (r.headers.authorization !== `Bearer ${BRAZE_KEY}`) return rep.code(401).send({ message: `Invalid API key: ${(r.headers.authorization ?? '').replace('Bearer ', '')}` }); });
    const bad = (b: Obj) => (b.subject === '' || b.subject === undefined ? 'Subject cannot be blank.' : (b.tags ?? []).some((t: string) => t !== 'Galley') ? 'Tags must already exist.' : undefined);
    a.post('/templates/email/create', async (r, rep) => { const b = r.body as Obj, e = !b.template_name || !b.body ? 'template_name and body are required.' : bad(b); if (e) return rep.code(400).send({ message: e }); const id = randomUUID(); st.items.set(id, { ...b, email_template_id: id }); return rep.code(201).send({ email_template_id: id, message: 'success' }); });
    a.post('/templates/email/update', async (r, rep) => { const b = r.body as Obj, have = st.items.get(b.email_template_id); if (!have) return rep.code(400).send({ message: 'Email template ID is invalid for this App Group.' }); const e = bad({ ...have, ...b }); if (e) return rep.code(400).send({ message: e }); st.items.set(b.email_template_id, { ...have, ...b }); return rep.code(201).send({ message: 'success' }); });
    a.get('/templates/email/info', async (r, rep) => st.items.get((r.query as Obj).email_template_id) ?? rep.code(400).send({ message: 'Email template ID is invalid for this App Group.' }));
    a.get('/templates/email/list', async () => ({ count: st.items.size, templates: [...st.items.values()].map((t) => ({ email_template_id: t.email_template_id, template_name: t.template_name })), message: 'success' }));
    a.get('/campaigns/data_series', async (r, rep) => {
      const q = r.query as Obj, m = sandboxResults(st, String(q.campaign_id ?? '')), length = Number(q.length); if (!(length >= 1 && length <= 100)) return rep.code(400).send({ message: 'length must be between 1 and 100.' });
      if (!m) return rep.code(400).send({ message: 'Invalid campaign ID.' });
      // Braze gives a row for each day, with the results of each variation inside it. This campaign has one variation, sent over two days.
      const part = (x: number, day: number) => (day ? Math.floor(x / 3) : x - Math.floor(x / 3)), day = (d: number) => ({ time: new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10), messages: { email: [{ variation_name: 'Variant 1', variation_api_id: `${String(q.campaign_id)}-1`, sent: part(m.sent, d), opens: part(m.opens, d) * 2, unique_opens: part(m.opens, d), clicks: part(m.clicks, d) * 2, unique_clicks: part(m.clicks, d), unsubscribes: part(m.unsubscribes, d), bounces: part(m.bounces, d), delivered: part(m.sent - m.bounces, d), reported_spam: 0 }] }, conversions: 0, unique_recipients: part(m.sent, d) });
      return { message: 'success', data: [day(1), day(0)] };
    });
  });

  const ims = (a: FastifyInstance, st: State) => a.post('/ims/token/v3', async (r, rep) => { const b = r.body as Obj; return b.client_id === CREDS.clientId && b.client_secret === CREDS.clientSecret && b.grant_type === 'client_credentials' ? { access_token: token(st), token_type: 'bearer', expires_in: 86399 } : rep.code(400).send({ error: 'invalid_client', error_description: 'invalid client_id parameter' }); });
  vendor('ajo', (a, st) => {
    ims(a, st);
    const err = (rep: FastifyReply, status: number, code: string, msg: string) => rep.code(status).send({ type: `https://ns.adobe.com/aep/errors/CJMMAS-${code}`, title: msg, status, report: { additionalContext: { detailedMessage: msg } }, 'error-chain': [] });
    a.register(async (x) => {
      x.addHook('preHandler', async (r, rep) => {
        if (!bearer(st, r)) return err(rep, 401, '1000-401', 'Invalid access token');
        if (r.headers['x-gw-ims-org-id'] !== ORG || !r.headers['x-api-key'] || !r.headers['x-sandbox-name']) return err(rep, 400, '1001-400', 'Missing required headers');
        const write = r.method !== 'GET';
        // The docs forbid Accept on writes without exempting the wildcard, so the strict reading is enforced here.
        if (write && r.headers.accept !== undefined) return err(rep, 406, '1002-406', 'Accept header is not supported on this request');
        if (!write && r.headers.accept !== ((r.params as Obj).id ? AJO_TYPE : AJO_TYPE.replace('.template.', '.template-list.'))) return err(rep, 406, '1003-406', 'Accept header must name the template media type');
        if (write && r.headers['content-type'] !== AJO_TYPE) return err(rep, 415, '1004-415', 'Unsupported content type');
        if (write && (!(r.body as Obj)?.name || (r.body as Obj).templateType !== 'content')) return err(rep, 400, '1005-400', 'name and templateType "content" are required');
      });
      type I = { Params: { id: string } };
      x.get('/', async (r) => { const items = [...st.items.values()].slice(0, Number((r.query as Obj).limit ?? 20)).map((t) => ({ id: t.id, name: t.name, templateType: t.templateType, channels: t.channels })); return { _page: { count: items.length }, items, _links: {} }; });
      x.post('/', async (r, rep) => { const id = randomUUID(), etag = `"${randomUUID()}"`; st.items.set(id, { ...(r.body as Obj), id, etag }); return rep.code(201).headers({ 'x-resource-id': id, location: `/templates/${id}`, etag }).send(); });
      x.get<I>('/:id', async (r, rep) => { const t = st.items.get(r.params.id); return t ? rep.header('etag', t.etag).send(t) : err(rep, 404, '1006-404', 'Template not found'); });
      x.put<I>('/:id', async (r, rep) => { const t = st.items.get(r.params.id); if (!t) return err(rep, 404, '1006-404', 'Template not found'); if (!r.headers['if-match']) return err(rep, 428, '1007-428', 'If-Match is required'); if (r.headers['if-match'] !== t.etag) return err(rep, 409, '1008-409', 'The template was changed by someone else'); const etag = `"${randomUUID()}"`; st.items.set(t.id, { ...(r.body as Obj), id: t.id, etag }); return rep.code(204).header('etag', etag).send(); });
    }, { prefix: '/ajo/content/templates' });
  });

  vendor('eloqua', (a, st) => {
    a.post('/auth/oauth2/token', async (r, rep) => { const b = r.body as Obj, basic = `Basic ${Buffer.from(`${CREDS.clientId}:${CREDS.clientSecret}`).toString('base64')}`; return r.headers.authorization === basic && b.username === `${LOGIN.site}\\${LOGIN.username}` && b.password === LOGIN.password ? { access_token: token(st), token_type: 'bearer', expires_in: 28800, refresh_token: randomUUID() } : rep.code(400).send({ error: 'invalid_grant', error_description: 'The username or password is incorrect' }); });
    a.register(async (x) => {
      x.addHook('preHandler', async (r, rep) => { if (!bearer(st, r)) return rep.code(401).send({ message: 'Not authenticated.' }); });
      const FIELDS = ['name', 'subject', 'htmlContent', 'plainText', 'isPlainTextEditable', 'emailGroupId', 'emailHeaderId', 'emailFooterId', 'encodingId', 'folderId'];
      const shape = (b: Obj, id: string) => { const o: Obj = { type: 'Email', id, currentStatus: 'Draft', dynamicContents: [], fieldMerges: [] }; for (const k of FIELDS) o[k] = b[k] === undefined ? '' : typeof b[k] === 'number' ? String(b[k]) : b[k]; return o; };
      const bad = (b: Obj) => (!b.name ? [{ type: 'ObjectValidationError', property: 'name', requirement: { type: 'NoLeadingOrTrailingWhitespaceRequirement' } }] : b.htmlContent?.html && /elqid="(?!\d+")/.test(b.htmlContent.html) ? [{ type: 'ObjectValidationError', property: 'htmlContent', requirement: { type: 'IdRequirement' } }] : undefined);
      type I = { Params: { id: string } };
      x.post('/email', async (r, rep) => { const b = r.body as Obj, e = bad(b); if (e) return rep.code(400).send(e); const o = shape(b, String(st.next++)); st.items.set(o.id, o); return rep.code(201).send(o); });
      x.get<I>('/email/:id', async (r, rep) => st.items.get(r.params.id) ?? rep.code(404).send());
      x.get('/emails', async (r) => { const pageSize = Number((r.query as Obj).count ?? 1000); return { type: 'QueryResultEmail', elements: [...st.items.values()].slice(0, pageSize).map((e) => ({ type: 'Email', id: e.id, name: e.name })), page: 1, pageSize, total: st.items.size }; });
      x.put<I>('/email/:id', async (r, rep) => { if (!st.items.has(r.params.id)) return rep.code(404).send(); const b = r.body as Obj, e = bad(b); if (e) return rep.code(400).send(e); const o = shape(b, r.params.id); st.items.set(o.id, o); return o; });
      for (const kind of ['dynamicContents', 'fieldMerges']) x.get(`/${kind}`, async (r) => { const m = /name='(.*)'/.exec((r.query as Obj).search ?? ''), elements = (st.extra[kind] ?? []).filter((e) => !m || e.name === m[1]); return { elements, page: 1, pageSize: 1000, total: elements.length }; });
    }, { prefix: '/api/REST/2.0/assets' });
  });

  vendor('veeva', (a, st) => {
    const err = (type: string, message: string) => ({ responseStatus: 'FAILURE', errors: [{ type, message }] }), root = '/api/v25.3', states = ['Draft', 'In Review', 'Approved for Production'];
    a.post(`${root}/auth`, async (r) => { const b = r.body as Obj; return b.username === LOGIN.username && b.password === LOGIN.password ? { responseStatus: 'SUCCESS', sessionId: token(st), userId: 1, vaultId: 1776, vaultIds: [{ id: 1776, name: 'Sandbox' }] } : err('USERNAME_OR_PASSWORD_INCORRECT', 'Authentication failed for user'); });
    const guard = (r: FastifyRequest) => (st.tokens.has(r.headers.authorization ?? '') ? undefined : err('INVALID_SESSION_ID', 'Invalid or expired session ID.'));
    a.get(`${root}/objects/users/me`, async (r) => guard(r) ?? { responseStatus: 'SUCCESS', users: [{ user: { id: 1, user_name__v: LOGIN.username } }] });
    a.post(`${root}/objects/documents`, async (r) => { const g = guard(r); if (g) return g; const b = await parts(r); for (const k of ['name__v', 'type__v', 'lifecycle__v']) if (!b[k]) return err('PARAMETER_REQUIRED', `Missing required parameter [${k}]`); if (b.file?.data.subarray(0, 5).toString() !== '%PDF-') return err('INVALID_DATA', 'The file is not a PDF'); const id = st.next++; st.items.set(String(id), { ...b, id, status__v: 'Draft', major_version_number__v: 0, minor_version_number__v: 1 }); return { responseStatus: 'SUCCESS', responseMessage: 'successfully created document', id }; });
    a.get<{ Params: { id: string } }>(`${root}/objects/documents/:id`, async (r) => { const g = guard(r); if (g) return g; const d = st.items.get(r.params.id); if (!d) return err('INVALID_DATA', 'The resource does not exist'); const { file: _f, ...document } = d; return { responseStatus: 'SUCCESS', document }; });
    a.post<{ Params: { id: string } }>('/_advance/:id', async (r, rep) => { const d = st.items.get(r.params.id); if (!d) return rep.code(404).send(); d.status__v = states[Math.min(states.indexOf(d.status__v) + 1, states.length - 1)]; return { status: d.status__v }; });
  });

  vendor('workfront', (a, st) => {
    ims(a, st);
    const guard = (r: FastifyRequest, rep: FastifyReply) => bearer(st, r) || (rep.code(401).send({ error: { class: 'com.attask.common.AuthenticationException', message: 'You are not currently logged in' } }), false);
    a.get('/attask/api/:v/task/search', async (r, rep) => (guard(r, rep) ? { data: [...st.items.values()].slice(0, Number((r.query as Obj).$$LIMIT ?? 100)).map((t) => ({ ID: t.ID, name: t.name, objCode: 'TASK' })) } : rep));
    a.get<{ Params: { id: string } }>('/attask/api/:v/task/:id', async (r, rep) => { if (!guard(r, rep)) return rep; const t = st.items.get(r.params.id); return t ? { data: t } : rep.code(404).send({ error: { message: 'TASK not found' } }); });
    a.post('/attask/api/:v/note', async (r, rep) => { if (!guard(r, rep)) return rep; const b = r.body as Obj; if (b.noteObjCode !== 'TASK' || !st.items.has(b.objID) || !b.noteText) return rep.code(400).send({ error: { message: 'objID and noteText are required' } }); const n = { ID: String(st.next++), objID: b.objID, noteText: b.noteText }; (st.extra.notes ??= []).push(n); return { data: n }; });
  });

  vendor('asana', (a, st) => {
    a.addHook('preHandler', async (r, rep) => { if (r.headers.authorization !== `Bearer ${ASANA_TOKEN}`) return rep.code(401).send({ errors: [{ message: 'Not Authorized' }] }); });
    type G = { Params: { gid: string } };
    a.get('/users/me', async () => ({ data: { gid: 'usr_asana_1', name: 'Galley Bot', email: 'asana.bot@acme.example' } }));
    a.get<G>('/tasks/:gid', async (r, rep) => { const t = st.items.get(r.params.gid); return t ? { data: t } : rep.code(404).send({ errors: [{ message: `task: Unknown object: ${r.params.gid}` }] }); });
    a.post<G>('/tasks/:gid/stories', async (r, rep) => { const d = (r.body as Obj).data; if (!st.items.has(r.params.gid) || !d || Boolean(d.text) === Boolean(d.html_text)) return rep.code(400).send({ errors: [{ message: 'Send either text or html_text.' }] }); const s = { gid: String(st.next++), task: r.params.gid, text: d.text }; (st.extra.stories ??= []).push(s); return rep.code(201).send({ data: s }); });
  });

  vendor('aem', (a) => {
    a.addHook('preHandler', async (r, rep) => { if (r.headers.authorization !== `Bearer ${AEM_TOKEN}`) return rep.code(401).send({ properties: { 'status.code': 401, 'status.message': 'Unauthorized' } }); });
    const self = (r: FastifyRequest) => `http://${r.headers.host}/aem`, missing = { class: ['core/response'], properties: { 'status.code': 404, 'status.message': 'Not found' } };
    const folder = (r: FastifyRequest, p: string) => ({ class: ['assets/folder'], properties: { name: p.split('/').pop(), title: p.split('/').pop() }, links: [{ rel: ['self'], href: `${self(r)}/api/assets/${p}.json` }] });
    const asset = (r: FastifyRequest, dir: string, x: { title: string }) => ({ class: ['assets/asset'], properties: { name: fileOf(x.title), 'dc:title': x.title, 'dc:format': 'image/png' }, links: [{ rel: ['self'], href: `${self(r)}/api/assets/${dir}/${fileOf(x.title)}.json` }, { rel: ['content'], href: `${self(r)}/content/dam/${dir}/${fileOf(x.title)}` }] });
    a.get('/api/assets.json', async (r) => ({ ...folder(r, ''), entities: [folder(r, 'acme')] }));
    a.get<{ Params: { '*': string } }>('/api/assets/*', async (r, rep) => {
      const p = r.params['*'].replace(/\.json$/, ''), dir = p.slice(0, p.lastIndexOf('/')), one = DAM[dir]?.find((x) => p.endsWith(`/${fileOf(x.title)}`)); if (one) return asset(r, dir, one);
      const here = DAM[p], subs = Object.keys(DAM).filter((k) => k.startsWith(`${p}/`)); if (!here && !subs.length) return rep.code(404).send(missing);
      // One asset a page, to exercise the "next" link.
      const at = Number((r.query as { offset?: string }).offset ?? 0), page = (here ?? []).slice(at, at + 1), doc = folder(r, p);
      return { ...doc, entities: [...subs.map((k) => folder(r, k)), ...page.map((x) => asset(r, p, x))], links: [...doc.links, ...(here && at + 1 < here.length ? [{ rel: ['next'], href: `${self(r)}/api/assets/${p}.json?offset=${at + 1}` }] : [])] };
    });
    a.get<{ Params: { '*': string } }>('/content/dam/*', async (r, rep) => { const p = r.params['*'], x = DAM[p.slice(0, p.lastIndexOf('/'))]?.find((i) => p.endsWith(`/${fileOf(i.title)}`)); return x ? rep.type('image/png').send(picture(600, 300, ...x.colors)) : rep.code(404).send(missing); });
  });

  vendor('bamboohr', hrRoutes);
  vendor('googledirectory', googleDirectoryRoutes);
  vendor('entra', entraRoutes);
  vendor('workday', workdayRoutes);
  vendor('rippling', ripplingRoutes);
  vendor('okta', oktaRoutes);
  vendor('gmail', mailRoutes);
  vendor('klaviyo', klaviyoRoutes);
  vendor('resend', resendRoutes);
  vendor('postmark', postmarkRoutes);
  vendor('smtp', smtpRoutes);
  vendor('jira', jiraRoutes);
  vendor('linear', linearRoutes);
  vendor('slack', slackRoutes);
  vendor('teams', teamsRoutes);
  vendor('litmus', litmusRoutes);
  vendor('eoa', eoaRoutes);

  const url = await app.listen({ port: opt.port ?? 0, host: opt.host ?? '127.0.0.1' });
  return { url, close: async () => { app.server.closeAllConnections(); await app.close(); } };
}
