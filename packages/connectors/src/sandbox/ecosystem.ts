import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { EmailMetrics } from '../types.js';

type Obj = Record<string, any>;
export interface SandboxState {
  tokens: Set<string>;
  items: Map<string, Obj>;
  extra: Record<string, Obj[]>;
  faults: { status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number }[];
  next: number;
}

export const SANDBOX_ECOSYSTEM = {
  klaviyoKey: 'sandbox-klaviyo-key',
  resendKey: 'sandbox-resend-key',
  postmarkServerToken: 'sandbox-postmark-server-token',
  smtpKey: 'sandbox-smtp-key',
  jiraEmail: 'jira.bot@acme.example',
  jiraToken: 'sandbox-jira-token',
  linearKey: 'lin_api_sandbox_linear_key',
  slackBotToken: 'xoxb-sandbox-slack-token',
  litmusKey: 'sandbox-litmus-key',
  eoaKey: 'sandbox-eoa-key',
  eoaPassword: 'sandbox-eoa-password',
} as const;

/** Made-up sends to try an A/B test with. The first two have a real difference, the third doesn't, and the early ones are too small to tell. */
export const PRACTICE_RESULTS: Record<string, EmailMetrics> = {
  'practice-a': { sent: 14_200, opens: 5_120, clicks: 426, unsubscribes: 31, bounces: 96 },
  'practice-b': { sent: 14_180, opens: 5_304, clicks: 539, unsubscribes: 28, bounces: 101 },
  'practice-c': { sent: 14_210, opens: 5_188, clicks: 440, unsubscribes: 35, bounces: 93 },
  'practice-early-a': { sent: 900, opens: 322, clicks: 27, unsubscribes: 2, bounces: 6 },
  'practice-early-b': { sent: 910, opens: 331, clicks: 38, unsubscribes: 1, bounces: 5 },
};
/** Numbers a test put there, or one of the practice sends. Anything else was never sent. */
export function sandboxResults(st: SandboxState, id: string): EmailMetrics | null {
  const m = st.extra.metrics?.find((x) => x.name === id);
  return m ? { sent: m.sent, opens: m.opens, clicks: m.clicks, unsubscribes: m.unsubscribes, bounces: m.bounces } : PRACTICE_RESULTS[id] ?? null;
}

export function klaviyoRoutes(a: FastifyInstance, st: SandboxState): void {
  const TYPE = 'application/vnd.api+json';
  a.addContentTypeParser(TYPE, { parseAs: 'string' }, (_r, body, done) => {
    try { done(null, body ? JSON.parse(body as string) : {}); } catch (e) { done(e as Error); }
  });
  a.addHook('preHandler', async (r, rep) => {
    if (r.headers.authorization !== `Klaviyo-API-Key ${SANDBOX_ECOSYSTEM.klaviyoKey}`) {
      return rep.code(401).send({ errors: [{ code: 'not_authenticated', detail: 'Invalid API key.' }] });
    }
    if (!r.headers.revision) {
      return rep.code(400).send({ errors: [{ code: 'invalid', detail: 'Missing revision header.' }] });
    }
  });
  a.get('/api/templates/', async (r) => ({ data: [...st.items.values()], links: { self: `http://${r.headers.host}${r.url}`, next: null, prev: null } }));
  a.post('/api/templates/', async (r, rep) => {
    const d = (r.body as Obj)?.data;
    if (d?.type !== 'template' || !d.attributes?.name || !d.attributes?.html) {
      return rep.code(400).send({ errors: [{ code: 'invalid', detail: 'template name and html are required.' }] });
    }
    const id = `klv_${st.next++}`, item = { type: 'template', id, attributes: { editor_type: 'CODE', ...d.attributes } };
    st.items.set(id, item);
    return rep.code(201).send({ data: item });
  });
  type I = { Params: { id: string } };
  a.get<I>('/api/templates/:id/', async (r, rep) => {
    const item = st.items.get(r.params.id);
    return item ? { data: item } : rep.code(404).send({ errors: [{ code: 'not_found', detail: 'Template not found.' }] });
  });
  a.patch<I>('/api/templates/:id/', async (r, rep) => {
    const have = st.items.get(r.params.id);
    if (!have) return rep.code(404).send({ errors: [{ code: 'not_found', detail: 'Template not found.' }] });
    const d = (r.body as Obj)?.data;
    const updated = { ...have, attributes: { ...have.attributes, ...(d?.attributes ?? {}) } };
    st.items.set(have.id, updated);
    return { data: updated };
  });
  a.get('/api/metrics', async () => ({ data: [{ type: 'metric', id: 'Sbx001', attributes: { name: 'Opened Email' } }] }));
  a.post('/api/campaign-values-reports', async (r, rep) => {
    const q = (r.body as Obj)?.data?.attributes ?? {}, no = (detail: string) => rep.code(400).send({ errors: [{ code: 'invalid', detail }] });
    if (!Array.isArray(q.statistics) || !q.statistics.length || !q.timeframe) return no('statistics and timeframe are required.');
    if (!q.conversion_metric_id) return no('conversion_metric_id is a required field.');
    const ids = /^contains-any\(campaign_id,(\[.*\])\)$/.exec(String(q.filter ?? ''))?.[1]; if (!ids) return no('Invalid filter.');
    const rows = (JSON.parse(ids) as string[]).flatMap((id) => { const m = sandboxResults(st, id); return m ? [{ id, all: { recipients: m.sent, opens_unique: m.opens, clicks_unique: m.clicks, unsubscribe_uniques: m.unsubscribes, bounced: m.bounces } as Obj }] : []; });
    return { data: { type: 'campaign-values-report', attributes: { results: rows.map(({ id, all }) => ({ groupings: { campaign_id: id, campaign_message_id: `${id}-message`, send_channel: 'email' }, statistics: Object.fromEntries((q.statistics as string[]).filter((k) => k in all).map((k) => [k, all[k]])) })) } } };
  });
}

export function resendRoutes(a: FastifyInstance, st: SandboxState): void {
  a.addHook('preHandler', async (r, rep) => {
    if (r.headers.authorization !== `Bearer ${SANDBOX_ECOSYSTEM.resendKey}`) {
      return rep.code(401).send({ name: 'validation_error', message: 'API key is invalid.' });
    }
  });
  a.get('/domains', async () => ({ object: 'list', has_more: false, data: [{ id: 'dom_sandbox_1', name: 'mail.acme.example', status: 'verified' }] }));
  a.post('/broadcasts', async (r, rep) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.from || !b.subject) return rep.code(422).send({ name: 'missing_required_field', message: 'from and subject are required.' });
    const id = `brd_${randomUUID().slice(0, 8)}`, item = { ...b, id, status: 'draft' };
    st.items.set(id, item);
    return rep.code(201).send({ id });
  });
  type I = { Params: { id: string } };
  a.get<I>('/broadcasts/:id', async (r, rep) => {
    const item = st.items.get(r.params.id);
    return item ?? rep.code(404).send({ name: 'not_found', message: 'Broadcast not found.' });
  });
  a.get<{ Querystring: Obj }>('/emails/metrics', async (r) => {
    const m = sandboxResults(st, String(r.query.broadcast_id ?? '')), all: Obj = { sent: m?.sent ?? 0, unique_opened: m?.opens ?? 0, unique_clicked: m?.clicks ?? 0, unsubscribed: m?.unsubscribes ?? 0, bounced: m?.bounces ?? 0 }, asked = String(r.query.metrics ?? '').split(',').filter((k) => k in all);
    return { object: 'metrics', start_date: r.query.start_date, metrics: asked, dimensions: [], granularity: 'daily', totals: Object.fromEntries(asked.map((k) => [k, all[k]])), data: [] };
  });
  a.patch<I>('/broadcasts/:id', async (r, rep) => {
    const have = st.items.get(r.params.id);
    if (!have) return rep.code(404).send({ name: 'not_found', message: 'Broadcast not found.' });
    const updated = { ...have, ...(r.body as Obj), id: have.id, status: 'draft' };
    st.items.set(have.id, updated);
    return { id: have.id };
  });
  a.post('/emails', async (r, rep) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.from || !Array.isArray(b.to) || !b.to.length || !b.subject || !b.html) {
      return rep.code(400).send({ name: 'validation_error', message: 'from, to, subject, and html are required.' });
    }
    const id = `re_${randomUUID().slice(0, 12)}`;
    (st.extra.sent ??= []).push({ id, ...b });
    return rep.code(200).send({ id });
  });
}

export function postmarkRoutes(a: FastifyInstance, st: SandboxState): void {
  a.addHook('preHandler', async (r, rep) => {
    if (r.headers['x-postmark-server-token'] !== SANDBOX_ECOSYSTEM.postmarkServerToken) {
      return rep.code(401).send({ ErrorCode: 10, Message: 'Request does not contain a valid Server token.' });
    }
  });
  a.get('/server', async () => ({ ID: 42001, Name: 'Acme Sandbox Postmark', Color: 'Purple', SmtpApiActivated: true }));
  a.get('/templates', async () => ({ TotalCount: st.items.size, Templates: [...st.items.values()] }));
  a.post('/templates', async (r, rep) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.Name || (!b.HtmlBody && !b.TextBody)) {
      return rep.code(422).send({ ErrorCode: 1101, Message: 'Template Name and HtmlBody are required.' });
    }
    const TemplateId = st.next++;
    const item = {
      TemplateId,
      Name: String(b.Name),
      Subject: b.Subject !== undefined ? String(b.Subject) : '',
      HtmlBody: b.HtmlBody !== undefined ? String(b.HtmlBody) : '',
      TextBody: b.TextBody !== undefined ? String(b.TextBody) : '',
      TemplateType: String(b.TemplateType ?? 'Standard'),
      Active: true,
    };
    st.items.set(String(TemplateId), item);
    return rep.code(200).send(item);
  });
  type I = { Params: { id: string } };
  a.get<I>('/templates/:id', async (r, rep) => {
    const item = st.items.get(r.params.id);
    return item ?? rep.code(404).send({ ErrorCode: 1101, Message: 'The TemplateId references a Template that does not exist.' });
  });
  a.put<I>('/templates/:id', async (r, rep) => {
    const have = st.items.get(r.params.id);
    if (!have) return rep.code(404).send({ ErrorCode: 1101, Message: 'The TemplateId references a Template that does not exist.' });
    const b = (r.body ?? {}) as Obj;
    const updated = {
      ...have,
      ...(b.Name !== undefined ? { Name: String(b.Name) } : {}),
      ...(b.Subject !== undefined ? { Subject: String(b.Subject) } : {}),
      ...(b.HtmlBody !== undefined ? { HtmlBody: String(b.HtmlBody) } : {}),
      ...(b.TextBody !== undefined ? { TextBody: String(b.TextBody) } : {}),
    };
    st.items.set(r.params.id, updated);
    return updated;
  });
  a.post('/email', async (r, rep) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.From || !b.To || !b.Subject || (!b.HtmlBody && !b.TextBody)) {
      return rep.code(422).send({ ErrorCode: 300, Message: 'From, To, Subject, and HtmlBody are required.' });
    }
    const MessageID = randomUUID();
    (st.extra.sent ??= []).push({ id: MessageID, ...b, subject: b.Subject });
    return rep.code(200).send({ To: b.To, SubmittedAt: new Date().toISOString(), MessageID, ErrorCode: 0, Message: 'OK' });
  });
}

export function smtpRoutes(a: FastifyInstance, st: SandboxState): void {
  const validBasic = `Basic ${Buffer.from(`sandbox:${SANDBOX_ECOSYSTEM.smtpKey}`).toString('base64')}`;
  a.addHook('preHandler', async (r, rep) => {
    const auth = r.headers.authorization ?? '';
    if (auth !== `Bearer ${SANDBOX_ECOSYSTEM.smtpKey}` && auth !== validBasic) {
      return rep.code(401).send({ message: 'Invalid SMTP relay credentials.' });
    }
  });
  a.post('/send', async (r, rep) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.from || !Array.isArray(b.to) || !b.to.length || !b.subject || !b.html) {
      return rep.code(400).send({ message: 'from, to, subject, and html are required.' });
    }
    const messageId = `<${randomUUID()}@smtp.acme.example>`;
    (st.extra.sent ??= []).push({ messageId, ...b });
    return { messageId, accepted: b.to };
  });
}

const JIRA_ADF_BRIEF = {
  type: 'doc',
  version: 1,
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Campaign: Q4 Advisory Check-In' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Invite wealth clients to review allocations and tax-loss harvesting before December 31.' }] },
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Target: High Net Worth & Mass Affluent' }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Landing page: ' }, { type: 'text', text: 'Book a review', marks: [{ type: 'link', attrs: { href: 'https://www.acme.example/q4-checkin' } }] }] }] },
      ],
    },
  ],
};

export function jiraRoutes(a: FastifyInstance, st: SandboxState): void {
  st.items.set('MKT-101', { id: '10101', key: 'MKT-101', fields: { summary: 'Q4 Advisory Check-In email', description: JIRA_ADF_BRIEF } });
  st.items.set('MKT-102', { id: '10102', key: 'MKT-102', fields: { summary: 'Plain brief campaign', description: 'Goal: announce new branch hours.\nLink: https://www.acme.example/hours' } });
  const basic = `Basic ${Buffer.from(`${SANDBOX_ECOSYSTEM.jiraEmail}:${SANDBOX_ECOSYSTEM.jiraToken}`).toString('base64')}`;
  const bearerTok = `Bearer ${SANDBOX_ECOSYSTEM.jiraToken}`;
  a.addHook('preHandler', async (r, rep) => {
    const auth = r.headers.authorization ?? '';
    if (auth !== basic && auth !== bearerTok) return rep.code(401).send({ errorMessages: ['Client must be authenticated to access this resource.'] });
  });
  a.get('/rest/api/3/myself', async () => ({ accountId: 'jira-bot-1', displayName: 'Galley Bot', emailAddress: SANDBOX_ECOSYSTEM.jiraEmail }));
  type I = { Params: { id: string } };
  a.get<I>('/rest/api/3/issue/:id', async (r, rep) => {
    const item = st.items.get(r.params.id);
    return item ?? rep.code(404).send({ errorMessages: [`Issue ${r.params.id} does not exist.`] });
  });
  a.post<I>('/rest/api/3/issue/:id/comment', async (r, rep) => {
    if (!st.items.has(r.params.id)) return rep.code(404).send({ errorMessages: ['Issue does not exist.'] });
    const b = (r.body ?? {}) as Obj;
    if (b.body?.type !== 'doc' || !Array.isArray(b.body?.content)) return rep.code(400).send({ errorMessages: ['Comment body must be valid ADF.'] });
    const entry = { id: String(st.next++), issue: r.params.id, body: b.body };
    (st.extra.comments ??= []).push(entry);
    return rep.code(201).send(entry);
  });
}

export function linearRoutes(a: FastifyInstance, st: SandboxState): void {
  const issueUuid = '11111111-1111-4111-8111-111111111142';
  st.items.set(issueUuid, {
    id: issueUuid,
    identifier: 'MKT-42',
    title: 'Spring IRA Contribution Reminder',
    description: 'Goal: remind clients of the April 15 IRA contribution deadline.\n\n- CTA: Fund your IRA\n- Link: https://www.acme.example/ira',
    url: 'https://linear.app/acme/issue/MKT-42/spring-ira-contribution-reminder',
  });
  a.addHook('preHandler', async (r, rep) => {
    const auth = r.headers.authorization ?? '';
    if (auth !== SANDBOX_ECOSYSTEM.linearKey && auth !== `Bearer ${SANDBOX_ECOSYSTEM.linearKey}`) {
      return rep.code(401).send({ errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] });
    }
  });
  a.post('/graphql', async (r) => {
    const { query = '', variables = {} } = (r.body ?? {}) as { query?: string; variables?: Obj };
    if (/\bviewer\b/.test(query)) {
      return { data: { viewer: { id: 'usr_linear_1', name: 'Galley Bot', email: 'linear.bot@acme.example' } } };
    }
    if (/\bcommentCreate\b/.test(query)) {
      const issueId = String(variables.issueId ?? ''), body = String(variables.body ?? '');
      const found = st.items.get(issueId);
      if (!found || !body) return { errors: [{ message: 'Entity not found', extensions: { code: 'ENTITY_NOT_FOUND' } }] };
      const c = { id: randomUUID(), issueId, identifier: found.identifier, body };
      (st.extra.comments ??= []).push(c);
      return { data: { commentCreate: { success: true, comment: { id: c.id } } } };
    }
    if (/\bissue\b/.test(query)) {
      const id = String(variables.id ?? '');
      const found = st.items.get(id) ?? [...st.items.values()].find((x) => x.identifier === id);
      if (!found) return { errors: [{ message: `Entity not found: ${id}`, extensions: { code: 'ENTITY_NOT_FOUND' } }] };
      return { data: { issue: found } };
    }
    return { errors: [{ message: 'Unsupported GraphQL operation.' }] };
  });
}

export function slackRoutes(a: FastifyInstance, st: SandboxState): void {
  const hook = async (r: FastifyRequest, rep: FastifyReply) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.text && !Array.isArray(b.blocks)) return rep.code(400).send('invalid_payload');
    (st.extra.messages ??= []).push({ mode: 'webhook', ...b });
    return rep.code(200).type('text/plain').send('ok');
  };
  a.get('/webhook', async () => ({ ok: true }));
  a.post('/webhook', hook);
  a.post('/', hook);

  const checkBot = (r: FastifyRequest, rep: FastifyReply): boolean => {
    if (r.headers.authorization !== `Bearer ${SANDBOX_ECOSYSTEM.slackBotToken}`) {
      void rep.code(200).send({ ok: false, error: 'invalid_auth' });
      return false;
    }
    return true;
  };
  a.post('/api/auth.test', async (r, rep) => {
    if (!checkBot(r, rep)) return rep;
    return { ok: true, team: 'Acme Sandbox', user: 'galley-bot', team_id: 'T001', user_id: 'U001' };
  });
  a.post('/api/chat.postMessage', async (r, rep) => {
    if (!checkBot(r, rep)) return rep;
    const b = (r.body ?? {}) as Obj;
    if (!b.channel) return { ok: false, error: 'channel_not_found' };
    const ts = `${Math.floor(Date.now() / 1000)}.000100`;
    (st.extra.messages ??= []).push({ mode: 'api', ts, ...b });
    return { ok: true, channel: b.channel, ts };
  });
}

export function teamsRoutes(a: FastifyInstance, st: SandboxState): void {
  const hook = async (r: FastifyRequest, rep: FastifyReply) => {
    const b = (r.body ?? {}) as Obj;
    const card = b.attachments?.[0];
    if (b.type !== 'message' || card?.contentType !== 'application/vnd.microsoft.card.adaptive' || card?.content?.type !== 'AdaptiveCard') {
      return rep.code(400).send({ message: 'Expected an Adaptive Card message attachment.' });
    }
    (st.extra.messages ??= []).push(b);
    return rep.code(200).type('text/plain').send('1');
  };
  a.get('/webhook', async () => ({ ok: true }));
  a.post('/webhook', hook);
  a.post('/', hook);
}

const DEFAULT_RENDER_CLIENTS = ['gmail_web', 'outlook_365', 'apple_mail_16'];

export function litmusRoutes(a: FastifyInstance, st: SandboxState): void {
  const valid = new Set([
    `Basic ${Buffer.from(`${SANDBOX_ECOSYSTEM.litmusKey}:`).toString('base64')}`,
    `Bearer ${SANDBOX_ECOSYSTEM.litmusKey}`,
  ]);
  a.addHook('preHandler', async (r, rep) => {
    if (r.url.includes('/_')) return;
    if (!valid.has(r.headers.authorization ?? '')) return rep.code(401).send({ message: 'Invalid Litmus credentials.' });
  });
  a.get('/v1/email_tests', async () => ({ tests: [...st.items.values()] }));
  a.post('/v1/email_tests', async (r, rep) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.name || !b.html) return rep.code(400).send({ message: 'name and html are required.' });
    const id = `lit_${st.next++}`, clients: string[] = Array.isArray(b.applications) && b.applications.length ? b.applications.map(String) : DEFAULT_RENDER_CLIENTS;
    const item = {
      id,
      name: b.name,
      subject: b.subject ?? '',
      html: b.html,
      state: 'queued',
      preview_url: `https://litmus.example/tests/${id}`,
      clients,
      results: clients.map((c) => ({ client: c, image_url: `https://cdn.litmus.example/captures/${id}/${c}.png`, status: 'complete' })),
    };
    st.items.set(id, item);
    return rep.code(201).send({ id, state: 'queued', preview_url: item.preview_url });
  });
  type I = { Params: { id: string } };
  a.get<I>('/v1/email_tests/:id', async (r, rep) => {
    const item = st.items.get(r.params.id);
    if (!item) return rep.code(404).send({ message: 'Email test not found.' });
    const state = item.overrideState ?? 'complete';
    return { id: item.id, state, preview_url: item.preview_url, results: item.results };
  });
  a.post<I>('/_set_status/:id', async (r, rep) => {
    const item = st.items.get(r.params.id);
    if (!item) return rep.code(404).send();
    item.overrideState = (r.body as Obj)?.status;
    return { ok: true };
  });
}

export function eoaRoutes(a: FastifyInstance, st: SandboxState): void {
  const valid = `Basic ${Buffer.from(`${SANDBOX_ECOSYSTEM.eoaKey}:${SANDBOX_ECOSYSTEM.eoaPassword}`).toString('base64')}`;
  a.addHook('preHandler', async (r, rep) => {
    if (r.url.includes('/_')) return;
    if (r.headers.authorization !== valid) return rep.code(401).send({ error: { message: 'Invalid Email on Acid credentials.' } });
  });
  a.get('/v5/auth', async () => ({ success: true }));
  a.get('/v5/email/clients', async () => ({ clients: DEFAULT_RENDER_CLIENTS.map((id) => ({ id, display_name: id })) }));
  a.post('/v5/email/tests', async (r, rep) => {
    const b = (r.body ?? {}) as Obj;
    if (!b.subject || !b.html) return rep.code(400).send({ error: { message: 'subject and html are required.' } });
    const id = `eoa_${st.next++}`, clients: string[] = Array.isArray(b.clients) && b.clients.length ? b.clients.map(String) : DEFAULT_RENDER_CLIENTS;
    const item = { id, subject: b.subject, html: b.html, reference_id: b.reference_id, status: 'queued', preview_url: `https://app.emailonacid.example/tests/${id}`, clients };
    st.items.set(id, item);
    return rep.code(201).send({ id, status: 'queued', preview_url: item.preview_url });
  });
  type I = { Params: { id: string } };
  a.get<I>('/v5/email/tests/:id/results', async (r, rep) => {
    const item = st.items.get(r.params.id);
    if (!item) return rep.code(404).send({ error: { message: 'Test not found.' } });
    const clientStatus = item.overrideStatus ?? 'complete';
    const out: Obj = {};
    for (const c of item.clients as string[]) {
      out[c] = { id: c, display_name: c, status: clientStatus, screenshots: { default: `https://cdn.emailonacid.example/captures/${item.id}/${c}.png` } };
    }
    return out;
  });
  a.post<I>('/_set_status/:id', async (r, rep) => {
    const item = st.items.get(r.params.id);
    if (!item) return rep.code(404).send();
    item.overrideStatus = (r.body as Obj)?.status;
    return { ok: true };
  });
}
