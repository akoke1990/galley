import { Client, bearer, seg, tally, type Req } from './http.js';
import type { ConnectionConfig, EmailConnector, MissingDependency, TestSendConnector, TestSendInput, TestSendResult } from './types.js';

const s = (cfg: ConnectionConfig, k: string) => (cfg.settings[k] === undefined || cfg.settings[k] === '' ? undefined : String(cfg.settings[k]));
const none = (notes?: string[]) => async () => ({ missing: [] as MissingDependency[], ...(notes?.length ? { notes } : {}) });

/**
 * Klaviyo Templates API. Klaviyo retires each revision two years after its date.
 * Stores CODE HTML templates only; never creates or sends campaigns.
 */
export const KLAVIYO_REVISION = '2026-10-15';
export function klaviyo(cfg: ConnectionConfig): EmailConnector {
  const TYPE = 'application/vnd.api+json';
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await c.request({
      ...r,
      url: c.base(r.path),
      ...(r.json !== undefined ? { contentType: TYPE } : {}),
      headers: { Authorization: `Klaviyo-API-Key ${cfg.credentials.apiKey ?? ''}`, revision: KLAVIYO_REVISION, Accept: TYPE, ...r.headers },
    });
    const detail = x.json?.errors?.[0]?.detail ?? x.json?.errors?.[0]?.title ?? x.json?.message;
    if (x.status === 401 || x.status === 403) throw c.error(x.status, x.json?.errors?.[0]?.code ?? 'AUTH', `Klaviyo sign-in failed: ${detail ?? `HTTP ${x.status}`}`);
    if (x.status < 200 || x.status > 299) throw c.error(x.status, x.json?.errors?.[0]?.code, `Klaviyo: ${detail ?? `HTTP ${x.status}`}`);
    return x.json;
  };
  return {
    provider: 'klaviyo',
    preflight: none(['Klaviyo CODE templates store HTML and plain text. Set the subject line on your Klaviyo campaign or flow.']),
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg);
      const r = await call(c, externalId
        ? { method: 'PATCH', path: `/api/templates/${seg(externalId)}/`, json: { data: { type: 'template', id: externalId, attributes: { name, html: p.html, text: p.text } } } }
        : { method: 'POST', path: '/api/templates/', json: { data: { type: 'template', attributes: { name, editor_type: 'CODE', html: p.html, text: p.text } } } });
      return { externalId: String(r?.data?.id ?? externalId), status: externalId ? 'updated' : 'created', requests: c.log };
    },
    async read(id) {
      const r = await call(new Client(cfg), { method: 'GET', path: `/api/templates/${seg(id)}/` });
      const a = r?.data?.attributes ?? {};
      return { name: String(a.name ?? ''), html: String(a.html ?? ''), ...(a.subject !== undefined ? { subject: String(a.subject) } : {}) };
    },
    /** Takes campaign IDs. One request covers them all, because Klaviyo allows only two of these a minute. */
    async pullMetrics(ids) {
      const c = new Client(cfg), odd = ids.find((id) => !/^[\w-]+$/.test(id));
      if (odd !== undefined) throw c.error(0, 'VALIDATION', `“${odd}” is not a Klaviyo campaign ID.`);
      // The report always wants a metric to count conversions with. Galley doesn't read conversions, so any metric will do.
      const metric = (await call(c, { method: 'GET', path: '/api/metrics' }))?.data?.[0]?.id;
      if (!metric) throw c.error(0, 'NO_METRIC', 'This Klaviyo account has no metrics yet, so it can’t report results.');
      const names = { sent: 'recipients', opens: 'opens_unique', clicks: 'clicks_unique', unsubscribes: 'unsubscribe_uniques', bounces: 'bounced' };
      const r = await call(c, { method: 'POST', path: '/api/campaign-values-reports', json: { data: { type: 'campaign-values-report', attributes: { statistics: Object.values(names), timeframe: { key: 'last_365_days' }, conversion_metric_id: metric, filter: `contains-any(campaign_id,[${ids.map((id) => `"${id}"`).join(',')}])` } } } });
      const results = (r?.data?.attributes?.results ?? []) as { groupings?: { campaign_id?: string; send_channel?: string }; statistics: Record<string, unknown> }[];
      return ids.map((id) => {
        const rows = results.filter((x) => x.groupings?.campaign_id === id && x.groupings.send_channel === 'email').map((x) => x.statistics);
        if (!rows.length) throw c.error(404, 'NO_RESULTS', `Klaviyo has no email results for campaign “${id}” in the last year.`);
        return tally(c, 'Klaviyo', rows, names);
      });
    },
  };
}

/**
 * Resend API — implements BOTH EmailConnector (draft broadcasts via /broadcasts, never calling /send)
 * AND TestSendConnector (one-off test delivery via POST /emails).
 */
export function resend(cfg: ConnectionConfig): EmailConnector & TestSendConnector {
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await c.request({ ...r, url: c.base(r.path), headers: { ...bearer(cfg.credentials.apiKey ?? ''), ...r.headers } });
    if (x.status === 401 || x.status === 403) throw c.error(x.status, x.json?.name ?? 'AUTH', `Resend sign-in failed: ${x.json?.message ?? `HTTP ${x.status}`}`);
    if (x.status < 200 || x.status > 299) throw c.error(x.status, x.json?.name, `Resend: ${x.json?.message ?? `HTTP ${x.status}`}`);
    return x.json;
  };
  return {
    provider: 'resend',
    preflight: none(['Resend broadcasts are saved as drafts. Send them from Resend when approved.']),
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg), from = s(cfg, 'from'), segmentId = s(cfg, 'segmentId'), replyTo = s(cfg, 'replyTo');
      const json = {
        name,
        ...(segmentId ? { segment_id: segmentId } : {}),
        ...(from ? { from } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject: p.subject,
        html: p.html,
        text: p.text,
      };
      const r = await call(c, externalId
        ? { method: 'PATCH', path: `/broadcasts/${seg(externalId)}`, json }
        : { method: 'POST', path: '/broadcasts', json });
      return { externalId: String(r?.id ?? externalId), status: externalId ? 'updated' : 'created', requests: c.log };
    },
    async read(id) {
      const r = await call(new Client(cfg), { method: 'GET', path: `/broadcasts/${seg(id)}` });
      return { name: String(r?.name ?? ''), html: String(r?.html ?? ''), ...(r?.subject !== undefined ? { subject: String(r.subject) } : {}) };
    },
    /** Takes broadcast IDs. Each person gets one email from a broadcast, so emails clicked at least once are people who clicked. */
    pullMetrics: (ids) => Promise.all(ids.map(async (id) => {
      const c = new Client(cfg), names = { sent: 'sent', opens: 'unique_opened', clicks: 'unique_clicked', unsubscribes: 'unsubscribed', bounces: 'bounced' }, since = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
      const r = await call(c, { method: 'GET', path: `/emails/metrics?broadcast_id=${seg(id)}&metrics=${Object.values(names).join(',')}&start_date=${since}` });
      return tally(c, 'Resend', [r?.totals ?? {}], names);
    })),
    async sendTest(input: TestSendInput): Promise<TestSendResult> {
      const c = new Client(cfg);
      const to = input.to.map((x) => x.trim()).filter(Boolean);
      if (!to.length) throw c.error(0, 'VALIDATION', 'Resend test send requires at least one recipient.');
      const from = input.from ?? s(cfg, 'from');
      if (!from) throw c.error(0, 'CONFIG', 'Resend test send requires a From address.');
      const replyTo = input.replyTo ?? s(cfg, 'replyTo');
      const r = await call(c, {
        method: 'POST',
        path: '/emails',
        json: { from, to, subject: input.subject, html: input.html, ...(input.text !== undefined ? { text: input.text } : {}), ...(replyTo ? { reply_to: replyTo } : {}) },
      });
      return { messageId: String(r?.id ?? ''), accepted: to, provider: 'resend' };
    },
  };
}

/**
 * Postmark API: templates, and one-off test messages via POST /email.
 * It has no results here, because Postmark counts clicks for each link rather than each person.
 */
export function postmark(cfg: ConnectionConfig): EmailConnector & TestSendConnector {
  const token = cfg.credentials.serverToken ?? cfg.credentials.apiKey ?? '';
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await c.request({
      ...r,
      url: c.base(r.path),
      headers: { 'X-Postmark-Server-Token': token, Accept: 'application/json', ...r.headers },
    });
    const code = x.json?.ErrorCode !== undefined ? String(x.json.ErrorCode) : undefined;
    const msg = x.json?.Message ?? x.json?.message;
    if (x.status === 401 || x.status === 403 || code === '10') {
      throw c.error(x.status, code ?? 'AUTH', `Postmark sign-in failed: ${msg ?? `HTTP ${x.status}`}`);
    }
    if (x.status < 200 || x.status > 299) {
      throw c.error(x.status, code, `Postmark: ${msg ?? `HTTP ${x.status}`}`);
    }
    return x.json;
  };
  return {
    provider: 'postmark',
    preflight: none(['Postmark templates are saved to your server without sending any email.']),
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg);
      const json: Record<string, unknown> = {
        Name: name,
        Subject: p.subject,
        HtmlBody: p.html,
        TextBody: p.text,
        ...(externalId ? {} : { TemplateType: 'Standard' }),
      };
      const r = await call(c, externalId
        ? { method: 'PUT', path: `/templates/${seg(externalId)}`, json }
        : { method: 'POST', path: '/templates', json });
      return {
        externalId: String(r?.TemplateId ?? externalId),
        status: externalId ? 'updated' : 'created',
        requests: c.log,
      };
    },
    async read(id) {
      const r = await call(new Client(cfg), { method: 'GET', path: `/templates/${seg(id)}` });
      return {
        name: String(r?.Name ?? ''),
        html: String(r?.HtmlBody ?? ''),
        ...(r?.Subject !== undefined ? { subject: String(r.Subject) } : {}),
      };
    },
    async sendTest(input: TestSendInput): Promise<TestSendResult> {
      const c = new Client(cfg);
      const to = input.to.map((x) => x.trim()).filter(Boolean);
      if (!to.length) throw c.error(0, 'VALIDATION', 'Postmark test send requires at least one recipient.');
      const from = input.from ?? s(cfg, 'from');
      if (!from) throw c.error(0, 'CONFIG', 'Postmark test send requires a From address.');
      const replyTo = input.replyTo ?? s(cfg, 'replyTo');
      const stream = s(cfg, 'messageStream');
      const r = await call(c, {
        method: 'POST',
        path: '/email',
        json: {
          From: from,
          To: to.join(', '),
          Subject: input.subject,
          HtmlBody: input.html,
          ...(input.text !== undefined ? { TextBody: input.text } : {}),
          ...(replyTo ? { ReplyTo: replyTo } : {}),
          ...(stream ? { MessageStream: stream } : {}),
        },
      });
      return { messageId: String(r?.MessageID ?? r?.id ?? ''), accepted: to, provider: 'postmark' };
    },
  };
}
