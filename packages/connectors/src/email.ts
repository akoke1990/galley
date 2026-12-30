import type { Companion, Package } from '@galley/compiler';
import { Client, bearer, imsToken, seg, tally, withToken, type Req, type Res } from './http.js';
import type { ConnectionConfig, EmailConnector, MissingDependency } from './types.js';

const none = async () => ({ missing: [] as MissingDependency[] });
const s = (cfg: ConnectionConfig, k: string) => (cfg.settings[k] === undefined || cfg.settings[k] === '' ? undefined : String(cfg.settings[k]));
const n = (cfg: ConnectionConfig, k: string) => { const v = Number(cfg.settings[k]); return Number.isFinite(v) && v > 0 ? v : undefined; };
/** Marketing assets still carrying an unresolved dependency would render broken, so they never leave Galley. */
function stop(c: Client, missing: MissingDependency[]): void {
  if (missing.length) throw c.error(0, 'MISSING_DEPENDENCY', `Set up ${missing.length} item(s) in the platform first: ${missing.map((m) => m.name).join(', ')}.`, missing);
}

export function sfmc(cfg: ConnectionConfig): EmailConnector {
  const call = (c: Client, r: Omit<Req, 'url'> & { path: string }) => withToken(c, async () => {
    const t = await c.request({ method: 'POST', url: c.auth('/v2/token'), json: { grant_type: 'client_credentials', client_id: cfg.credentials.clientId, client_secret: cfg.credentials.clientSecret, ...(s(cfg, 'accountId') ? { account_id: s(cfg, 'accountId') } : {}) } });
    if (t.status !== 200 || !t.json?.access_token) throw c.error(t.status, t.json?.error ?? 'AUTH', `Marketing Cloud sign-in failed: ${t.json?.error_description ?? 'unexpected response'}.`);
    return { value: t.json.access_token, seconds: Number(t.json.expires_in) || 1080 };
  }, (token) => c.request({ ...r, url: c.base(r.path), headers: bearer(token) }));
  const check = (c: Client, r: Res) => {
    // Casing of error fields differs between the reference and observed responses, so accept both.
    if (r.status < 200 || r.status > 299) throw c.error(r.status, String(r.json?.errorcode ?? r.json?.ErrorCode ?? '') || undefined, `Marketing Cloud: ${r.json?.message ?? r.json?.Message ?? `HTTP ${r.status}`}`);
    return r.json;
  };
  return {
    provider: 'sfmc', preflight: none,
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg), categoryId = n(cfg, 'categoryId');
      const json = { ...(externalId ? { id: Number(externalId) } : {}), name, channels: { email: true, web: false }, assetType: { name: 'htmlemail', id: 208 }, ...(categoryId ? { category: { id: categoryId } } : {}), views: { html: { content: p.html }, text: { content: p.text }, subjectline: { content: p.subject }, preheader: { content: p.preheader } } };
      const a = check(c, await call(c, externalId ? { method: 'PUT', path: `/asset/v1/content/assets/${seg(externalId)}`, json } : { method: 'POST', path: '/asset/v1/content/assets', json }));
      return { externalId: String(a.id ?? externalId), status: externalId ? 'updated' : 'created', requests: c.log };
    },
    async read(id) {
      const c = new Client(cfg), a = check(c, await call(c, { method: 'GET', path: `/asset/v1/content/assets/${seg(id)}` }));
      return { name: a.name, html: a.views?.html?.content ?? '', subject: a.views?.subjectline?.content };
    },
  };
}

export function braze(cfg: ConnectionConfig): EmailConnector {
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await c.request({ ...r, url: c.base(r.path), headers: bearer(cfg.credentials.apiKey ?? '') });
    if (x.status < 200 || x.status > 299) throw c.error(x.status, undefined, `Braze: ${x.json?.message ?? `HTTP ${x.status}`}`);
    return x.json;
  };
  const LIMIT = 400 * 1024;
  return {
    provider: 'braze', preflight: none,
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg), bytes = Buffer.byteLength(p.html);
      if (bytes > LIMIT) throw c.error(0, 'TOO_LARGE', `The email is ${Math.round(bytes / 1024)} KB. Braze documents a 400 KB limit.`);
      const tags = Array.isArray(cfg.settings.tags) ? cfg.settings.tags.map(String) : [];
      const json = { ...(externalId ? { email_template_id: externalId } : {}), template_name: name, subject: p.subject, body: p.html, plaintext_body: p.text, preheader: p.preheader, should_inline_css: false, ...(tags.length ? { tags } : {}) };
      const r = await call(c, { method: 'POST', path: externalId ? '/templates/email/update' : '/templates/email/create', json });
      return { externalId: String(externalId ?? r.email_template_id), status: externalId ? 'updated' : 'created', requests: c.log };
    },
    async read(id) {
      const c = new Client(cfg), r = await call(c, { method: 'GET', path: `/templates/email/info?email_template_id=${seg(id)}` });
      return { name: r.template_name, html: r.body, subject: r.subject };
    },
    /** Takes a campaign ID, or `campaign:variation` for one version of a campaign. Braze counts a person once in seven days. */
    pullMetrics: (ids) => Promise.all(ids.map(async (id) => {
      const c = new Client(cfg), [campaign = '', variation] = id.split(':');
      const r = await call(c, { method: 'GET', path: `/campaigns/data_series?campaign_id=${seg(campaign)}&length=100` });
      const rows = ((r?.data ?? []) as { messages?: { email?: Record<string, unknown>[] } }[]).flatMap((day) => day.messages?.email ?? []).filter((m) => !variation || m.variation_api_id === variation);
      if (!rows.length) throw c.error(404, 'NO_RESULTS', `Braze has no email results for “${id}”.`);
      return tally(c, 'Braze', rows, { sent: 'sent', opens: 'unique_opens', clicks: 'unique_clicks', unsubscribes: 'unsubscribes', bounces: 'bounces' });
    })),
  };
}

export function ajo(cfg: ConnectionConfig): EmailConnector {
  const TYPE = 'application/vnd.adobe.ajo.template.v1+json';
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await withToken(c, () => imsToken(c, 'openid,AdobeID,read_organizations,additional_info.projectedProductContext'), (token) => c.request({ ...r, url: c.base(r.path), contentType: TYPE, headers: { ...bearer(token), 'x-api-key': cfg.credentials.clientId ?? '', 'x-gw-ims-org-id': s(cfg, 'orgId') ?? '', 'x-sandbox-name': s(cfg, 'sandboxName') ?? 'prod', ...r.headers } }));
    if (x.status < 200 || x.status > 299) throw c.error(x.status, x.json?.type?.split('/').pop(), `Journey Optimizer: ${x.json?.report?.additionalContext?.detailedMessage ?? x.json?.title ?? `HTTP ${x.status}`}`);
    return x;
  };
  const get = (c: Client, id: string) => call(c, { method: 'GET', path: `/ajo/content/templates/${seg(id)}`, headers: { Accept: TYPE } });
  return {
    provider: 'ajo', preflight: none,
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg), json = { name, templateType: 'content', channels: ['email'], source: { origin: 'external' }, template: { subject: p.subject, html: { body: p.html }, text: { syncFromHtml: false, body: p.text } } };
      if (externalId) {
        const etag = (await get(c, externalId)).headers.etag;
        if (!etag) throw c.error(0, 'NO_ETAG', 'Journey Optimizer returned no version for this template, so it was not overwritten.');
        await call(c, { method: 'PUT', path: `/ajo/content/templates/${seg(externalId)}`, json, headers: { 'If-Match': etag } });
        return { externalId, status: 'updated', requests: c.log };
      }
      const r = await call(c, { method: 'POST', path: '/ajo/content/templates', json });
      const id = r.headers['x-resource-id'] ?? r.headers.location?.split('/').pop();
      if (!id) throw c.error(r.status, 'NO_ID', 'Journey Optimizer created the template but returned no id.');
      return { externalId: String(id), status: 'created', requests: c.log };
    },
    async read(id) {
      const { json } = await get(new Client(cfg), id);
      return { name: json.name, html: json.template?.html?.body ?? '', subject: json.template?.subject };
    },
  };
}

const EDITABLE = 'galleyBody';
/** Marketo builds emails from a template with a named editable region, so the body moves into that region. */
export function splitForMarketo(html: string): { template: string; body: string } {
  const m = /^([\s\S]*?<body[^>]*>)([\s\S]*)(<\/body>[\s\S]*)$/i.exec(html);
  if (!m) throw new Error('The email has no body.');
  return { template: `${m[1]}<div class="mktEditable" id="${EDITABLE}"></div>${m[3]}`, body: m[2]! };
}
export function marketo(cfg: ConnectionConfig): EmailConnector {
  const EXPIRED = new Set(['601', '602']);
  // Marketo reports most failures as HTTP 200 with success:false.
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await withToken(c, async () => {
      const t = await c.request({ method: 'GET', url: c.auth(`/oauth/token?${new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.credentials.clientId ?? '', client_secret: cfg.credentials.clientSecret ?? '' })}`) });
      if (t.status !== 200 || !t.json?.access_token) throw c.error(t.status, t.json?.error ?? 'AUTH', `Marketo sign-in failed: ${t.json?.error_description ?? 'unexpected response'}.`);
      return { value: t.json.access_token, seconds: Number(t.json.expires_in) || 3600 };
    }, (token) => c.request({ ...r, url: c.base(r.path), headers: bearer(token) }), (q) => q.status === 401 || (q.json?.success === false && EXPIRED.has(String(q.json.errors?.[0]?.code))));
    const e = x.json?.errors?.[0];
    if (x.status < 200 || x.status > 299 || x.json?.success !== true) throw c.error(x.status, e ? String(e.code) : undefined, `Marketo: ${e?.message ?? `HTTP ${x.status}`}`);
    return (x.json.result ?? []) as any[];
  };
  const folderId = () => n(cfg, 'folderId') ?? 0, folderType = () => (s(cfg, 'folderType') === 'Folder' ? 'Folder' : 'Program');
  const check = async (c: Client, p: Package) => {
    const want = p.companions.filter((x): x is Extract<Companion, { kind: 'script_token' }> => x.kind === 'script_token');
    if (!want.length) return [];
    const have = (await call(c, { method: 'GET', path: `/rest/asset/v1/folder/${folderId()}/tokens.json?folderType=${folderType()}` })).flatMap((r) => r.tokens ?? []);
    const norm = (v: unknown) => String(v ?? '').replace(/\r\n/g, '\n').trim();
    const total = want.reduce((k, w) => k + Buffer.byteLength(w.body), 0);
    if (total > 100_000) throw c.error(0, 'TOO_LARGE', `The personalized sections need ${total} bytes of script. Marketo allows 100,000 per email.`);
    return want.flatMap((w): MissingDependency[] => {
      const t = have.find((x) => x.name === w.name && /script/i.test(x.type));
      const stale = t && t.value !== undefined && t.value !== '' && norm(t.value) !== norm(w.body);
      if (t && !stale) return [];
      return [{ kind: stale ? 'script_token_outdated' : 'script_token', name: w.name, body: w.body, instructions: `In Marketo, open the program's My Tokens tab, ${stale ? 'edit the' : 'add an'} Email Script token named "${w.name}", paste this script, and tick these fields in the script editor: ${w.fields.join(', ')}. Marketo has no documented API for this step.` }];
    });
  };
  return {
    provider: 'marketo',
    preflight: async (p) => ({ missing: await check(new Client(cfg), p) }),
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg);
      stop(c, await check(c, p));
      const { template, body } = splitForMarketo(p.html), folder = JSON.stringify({ id: folderId(), type: folderType() });
      const file = (extra: Record<string, string> = {}) => { const f = new FormData(); for (const [k, v] of Object.entries(extra)) f.set(k, v); f.set('content', new Blob([template], { type: 'text/html' }), 'template.html'); return f; };
      let id = externalId, tid: number;
      if (id) {
        tid = (await call(c, { method: 'GET', path: `/rest/asset/v1/email/${seg(id)}.json` }))[0]?.template;
        await call(c, { method: 'POST', path: `/rest/asset/v1/emailTemplate/${tid}/content.json`, multipart: file() });
      } else {
        tid = (await call(c, { method: 'POST', path: '/rest/asset/v1/emailTemplates.json', multipart: file({ name: `${name} (Galley template)`, folder: JSON.stringify({ id: n(cfg, 'templateFolderId') ?? folderId(), type: 'Folder' }) }) }))[0].id;
      }
      await call(c, { method: 'POST', path: `/rest/asset/v1/emailTemplate/${tid}/approveDraft.json` });
      if (!id) id = String((await call(c, { method: 'POST', path: '/rest/asset/v1/emails.json', form: { name, folder, template: String(tid), subject: p.subject, fromName: s(cfg, 'fromName') ?? '', fromEmail: s(cfg, 'fromEmail') ?? '', replyEmail: s(cfg, 'replyEmail') ?? s(cfg, 'fromEmail') ?? '' } }))[0].id);
      else await call(c, { method: 'POST', path: `/rest/asset/v1/email/${seg(id)}/content.json`, form: { subject: JSON.stringify({ type: 'Text', value: p.subject }) } });
      await call(c, { method: 'POST', path: `/rest/asset/v1/email/${seg(id)}/content/${EDITABLE}.json`, form: { type: 'Text', value: body, textValue: p.text } });
      return { externalId: id, status: externalId ? 'updated' : 'created', requests: c.log };
    },
    async read(id) {
      const c = new Client(cfg), [e] = await call(c, { method: 'GET', path: `/rest/asset/v1/email/${seg(id)}.json` }), [f] = await call(c, { method: 'GET', path: `/rest/asset/v1/email/${seg(id)}/fullContent.json` });
      return { name: e.name, html: f?.content ?? '', subject: e.subject?.value };
    },
  };
}

export function eloqua(cfg: ConnectionConfig): EmailConnector {
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const k = cfg.credentials;
    const x = await withToken(c, async () => {
      const t = await c.request({ method: 'POST', url: c.auth('/auth/oauth2/token'), headers: { Authorization: `Basic ${Buffer.from(`${k.clientId}:${k.clientSecret}`).toString('base64')}` }, json: { grant_type: 'password', scope: 'full', username: `${k.site}\\${k.username}`, password: k.password } });
      if (t.status !== 200 || !t.json?.access_token) throw c.error(t.status, t.json?.error ?? 'AUTH', `Eloqua sign-in failed: ${t.json?.error_description ?? 'unexpected response'}.`);
      return { value: t.json.access_token, seconds: Math.min(Number(t.json.expires_in) || 3600, 3600) };
    }, (token) => c.request({ ...r, url: c.base(r.path), headers: bearer(token) }));
    if (x.status < 200 || x.status > 299) {
      const e = Array.isArray(x.json) ? x.json[0] : x.json;
      throw c.error(x.status, e?.type, `Eloqua: ${e ? [e.property ?? e.parameter, e.requirement?.type ?? e.message].filter(Boolean).join(' ') || `HTTP ${x.status}` : `HTTP ${x.status}`}`);
    }
    return x.json;
  };
  const ids = (key: string) => (cfg.settings[key] ?? {}) as Record<string, string>;
  const find = async (c: Client, kind: 'dynamicContents' | 'fieldMerges', name: string): Promise<any> => {
    const r = await call(c, { method: 'GET', path: `/api/REST/2.0/assets/${kind}?depth=complete&search=${seg(`name='${name}'`)}` });
    return (r.elements ?? []).find((x: { name: string }) => x.name === name);
  };
  /** Ids mapped by hand in settings win, for accounts where lookup is unavailable. */
  const resolve = async (c: Client, p: Package) => {
    const missing: MissingDependency[] = [], map: [string, string][] = [];
    for (const w of p.companions) {
      if (w.kind === 'dynamic_content') {
        const manual = ids('dynamicContentIds')[w.name];
        if (manual) { map.push([w.placeholder, manual]); continue; }
        const have = await find(c, 'dynamicContents', w.name), norm = (v: unknown) => String(v ?? '').trim();
        const same = have && norm(have.defaultContentSection?.contentHtml) === norm(w.defaultHtml) && w.rules.length === (have.rules ?? []).length && w.rules.every((r, i) => have.rules[i].name === r.name && norm(have.rules[i].contentSection?.contentHtml) === norm(r.html));
        if (same) map.push([w.placeholder, String(have.id)]);
        else missing.push({ kind: have ? 'dynamic_content_outdated' : 'dynamic_content', name: w.name, body: JSON.stringify({ rules: w.rules, default: w.defaultHtml }, null, 2), instructions: `In Eloqua, ${have ? 'update the' : 'create a'} Dynamic Content asset named "${w.name}" with these rules in this order: ${w.rules.map((r) => r.name).join(', ')}, then the default content.` });
      } else if (w.kind === 'field_merge' && !ids('fieldMergeIds')[w.name]) {
        const have = await find(c, 'fieldMerges', w.name);
        if (!have || (w.fallback && have.defaultValue !== w.fallback)) missing.push({ kind: have ? 'field_merge_outdated' : 'field_merge', name: w.name, instructions: `In Eloqua, ${have ? 'update the' : 'create a'} field merge named "${w.name}" for ${w.field}${w.fallback ? ` with the default value "${w.fallback}"` : ''}.` });
      }
    }
    return { missing, map };
  };
  return {
    provider: 'eloqua',
    preflight: async (p) => ({ missing: (await resolve(new Client(cfg), p)).missing }),
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg), { missing, map } = await resolve(c, p);
      stop(c, missing);
      const html = map.reduce((h, [from, to]) => h.split(from).join(to), p.html);
      const content = { name, subject: p.subject, htmlContent: { type: 'RawHtmlContent', html }, plainText: p.text, isPlainTextEditable: 'true' };
      if (externalId) {
        // PUT blanks anything left out, so start from the current asset.
        const now = await call(c, { method: 'GET', path: `/api/REST/2.0/assets/email/${seg(externalId)}?depth=complete` });
        await call(c, { method: 'PUT', path: `/api/REST/2.0/assets/email/${seg(externalId)}`, json: { ...now, ...content } });
        return { externalId, status: 'updated', requests: c.log };
      }
      const refs = Object.fromEntries(['emailGroupId', 'emailHeaderId', 'emailFooterId', 'encodingId', 'folderId'].flatMap((k) => (n(cfg, k) ? [[k, n(cfg, k)]] : [])));
      const r = await call(c, { method: 'POST', path: '/api/REST/2.0/assets/email', json: { ...refs, ...content } });
      return { externalId: String(r.id), status: 'created', requests: c.log };
    },
    async read(id) {
      const r = await call(new Client(cfg), { method: 'GET', path: `/api/REST/2.0/assets/email/${seg(id)}?depth=complete` });
      return { name: r.name, html: r.htmlContent?.html ?? '', subject: r.subject };
    },
  };
}
