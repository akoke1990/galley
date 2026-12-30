import http from 'node:http';
import https from 'node:https';
import { guardOptions, isLoopback } from './guard.js';
import { GOOGLE_DIRECTORY_SCOPE } from './directories.js';
import { GMAIL_SCOPE } from './gmail.js';
import { NO_KEY, delegated, serviceAccount } from './google.js';
import { Client, bearer, imsToken, seg, type Req } from './http.js';
import { KLAVIYO_REVISION } from './modern-esp.js';
import type { ConnectionConfig, VerifyResult } from './types.js';

const PROBE_TIMEOUT_MS = 10_000;
const PROBE_MAX_BYTES = 2 * 1024 * 1024;

export interface SafeFetchResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}

/**
 * Guarded HTTP probe built on `guard.ts`: enforces HTTPS away from loopback, blocks embedded credentials,
 * blocks private/reserved IPs (including DNS rebinding via `guardOptions`), refuses redirects, and caps size & time.
 */
export async function safeFetch(rawUrl: string, init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}): Promise<SafeFetchResult> {
  let u: URL;
  try { u = new URL(rawUrl); } catch { throw new Error('The endpoint address is not a valid URL.'); }
  if (u.username || u.password) throw new Error('Do not put credentials in the endpoint address.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u))) throw new Error('Endpoint connections must use https.');
  const guard = guardOptions(u);
  const body = init.body !== undefined ? Buffer.from(init.body) : undefined;
  const headers: Record<string, string> = { ...(init.headers ?? {}), ...(body ? { 'Content-Length': String(body.length) } : {}) };
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: init.method ?? 'GET', headers, signal: AbortSignal.timeout(init.timeoutMs ?? PROBE_TIMEOUT_MS), ...guard }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.destroy(); return reject(new Error('Endpoint returned a redirect, which Galley does not follow.')); }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (c: Buffer) => {
        bytes += c.length;
        if (bytes > PROBE_MAX_BYTES) { res.destroy(new Error('Response too large.')); return; }
        chunks.push(c);
      });
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: unknown;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        resolve({ status, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

function redact(msg: string, secrets: (string | undefined)[]): string {
  let out = msg;
  for (const v of secrets) if (v && v.length > 3) out = out.split(v).join('[redacted]');
  return out.slice(0, 500);
}

const s = (cfg: ConnectionConfig, k: string) => (cfg.settings[k] === undefined || cfg.settings[k] === '' ? undefined : String(cfg.settings[k]));
const basic = (user: string, password: string) => ({ Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` });
const fail = (detail: string): never => { throw new Error(detail); };
/** Platforms put their reason in different places. */
const reason = (j: any): string | undefined => {
  const e = j?.errors?.[0] ?? j?.error, text = j?.error_description ?? e?.detail ?? e?.message ?? e?.title ?? (typeof e === 'string' ? e : undefined) ?? j?.errorMessages?.[0] ?? j?.report?.additionalContext?.detailedMessage ?? j?.properties?.['status.message'] ?? j?.Message ?? j?.message ?? j?.title;
  return text === undefined ? undefined : String(text);
};
const WEBHOOK = 'A webhook can only be tested by posting to it. Add it under Slack & Teams notifications, then use “Send test”.';
const refused = (j: any) => !!(j?.errors?.length || j?.error || j?.ok === false || j?.success === false);
const text = (v: unknown): v is string => typeof v === 'string' && v !== '';

/**
 * Signs in and makes one request that only reads. It reports success only when the platform answered in a way its own documentation
 * describes, so a sign-in page or a proxy that says 200 to everything doesn't pass. Where nothing can be learned without posting,
 * sending or paying, it contacts nobody and says so.
 */
export async function verifyConnection(cfg: ConnectionConfig): Promise<VerifyResult> {
  const started = Date.now();
  const done = (state: VerifyResult['state'], detail: string, account?: string): VerifyResult => ({ ok: state === 'ok', state, provider: cfg.provider, latencyMs: Math.max(0, Date.now() - started), detail: redact(detail, Object.values(cfg.credentials)), ...(account ? { account } : {}) });
  const ok = (detail: string, account?: string) => done('ok', detail, account), unknown = (detail: string) => done('not_checked', detail);

  try {
    const c = new Client({ ...cfg, settings: { ...cfg.settings, timeoutMs: Number(cfg.settings.timeoutMs) || PROBE_TIMEOUT_MS } }), k = cfg.credentials;
    /** `real` looks for something only this platform answers with. */
    const read = async (name: string, r: Req, real: (json: any) => boolean): Promise<any> => {
      const x = await c.request(r);
      if (x.status < 200 || x.status > 299) fail(`${name} refused: ${reason(x.json) ?? `HTTP ${x.status}`}`);
      if (!real(x.json ?? {})) fail(refused(x.json) ? `${name} refused: ${reason(x.json) ?? 'it gave no reason'}` : `Something answered at this address, but not the way ${name} does. Check the address.`);
      return x.json;
    };
    const signIn = async (name: string, r: Req) => {
      const x = await c.request(r);
      if (x.status !== 200 || !text(x.json?.access_token)) fail(`${name} sign-in failed: ${reason(x.json) ?? (x.status === 200 ? 'something else answered at the sign-in address.' : `HTTP ${x.status}`)}`);
      return bearer(x.json.access_token);
    };

    switch (cfg.provider) {
      // ---------- Email platforms ----------
      case 'sfmc': {
        const headers = await signIn('Marketing Cloud', { method: 'POST', url: c.auth('/v2/token'), json: { grant_type: 'client_credentials', client_id: k.clientId, client_secret: k.clientSecret, ...(s(cfg, 'accountId') ? { account_id: s(cfg, 'accountId') } : {}) } });
        await read('Marketing Cloud', { method: 'GET', url: c.base('/asset/v1/content/assets?$page=1&$pagesize=1'), headers }, (j) => Array.isArray(j.items) && typeof j.count === 'number');
        return ok('Signed in and listed Content Builder. Saving an email wasn’t tried.', s(cfg, 'accountId'));
      }
      case 'marketo': {
        const headers = await signIn('Marketo', { method: 'GET', url: c.auth(`/oauth/token?${new URLSearchParams({ grant_type: 'client_credentials', client_id: k.clientId ?? '', client_secret: k.clientSecret ?? '' })}`) });
        await read('Marketo', { method: 'GET', url: c.base('/rest/asset/v1/emails.json?maxReturn=1'), headers }, (j) => j.success === true && text(j.requestId));
        return ok('Signed in and listed emails. Saving one wasn’t tried.');
      }
      case 'eloqua': {
        const headers = await signIn('Eloqua', { method: 'POST', url: c.auth('/auth/oauth2/token'), headers: basic(k.clientId ?? '', k.clientSecret ?? ''), json: { grant_type: 'password', scope: 'full', username: `${k.site}\\${k.username}`, password: k.password } });
        await read('Eloqua', { method: 'GET', url: c.base('/api/REST/2.0/assets/emails?count=1&depth=minimal'), headers }, (j) => Array.isArray(j.elements) && typeof j.total === 'number');
        return ok('Signed in and listed emails. Saving one wasn’t tried.', k.site);
      }
      case 'ajo': {
        const headers = { ...bearer((await imsToken(c, 'openid,AdobeID,read_organizations,additional_info.projectedProductContext')).value), 'x-api-key': k.clientId ?? '', 'x-gw-ims-org-id': s(cfg, 'orgId') ?? '', 'x-sandbox-name': s(cfg, 'sandboxName') ?? 'prod', Accept: 'application/vnd.adobe.ajo.template-list.v1+json' };
        await read('Journey Optimizer', { method: 'GET', url: c.base('/ajo/content/templates?limit=1'), headers }, (j) => Array.isArray(j.items) && !!j._page);
        return ok('Signed in and listed content templates. Saving one wasn’t tried.', s(cfg, 'orgId'));
      }
      case 'braze':
        await read('Braze', { method: 'GET', url: c.base('/templates/email/list?limit=1'), headers: bearer(k.apiKey ?? '') }, (j) => Array.isArray(j.templates) && typeof j.count === 'number');
        return ok('The key works and can list email templates. Saving one wasn’t tried.');
      case 'mailgun': {
        const domain = String(cfg.settings.domain ?? '').trim(); if (!domain) fail('Mailgun is missing a sending domain.');
        await read('Mailgun', { method: 'GET', url: c.base(`/v3/${seg(domain)}/templates?limit=1`), headers: basic('api', k.apiKey ?? '') }, (j) => Array.isArray(j.items) && !!j.paging);
        return ok('The key works and can list this domain’s templates. Saving one wasn’t tried.', domain);
      }
      case 'klaviyo':
        await read('Klaviyo', { method: 'GET', url: c.base('/api/templates/?page%5Bsize%5D=1'), headers: { Authorization: `Klaviyo-API-Key ${k.apiKey ?? ''}`, revision: KLAVIYO_REVISION, Accept: 'application/vnd.api+json' } }, (j) => Array.isArray(j.data) && text(j.links?.self));
        return ok('The key works and can list templates. Saving one wasn’t tried.');
      case 'resend': {
        const j = await read('Resend', { method: 'GET', url: c.base('/domains?limit=1'), headers: bearer(k.apiKey ?? '') }, (x) => x.object === 'list' && Array.isArray(x.data));
        return ok('The key works and can list your domains. Saving a draft wasn’t tried.', j.data[0]?.name);
      }
      case 'postmark': {
        const j = await read('Postmark', { method: 'GET', url: c.base('/server'), headers: { 'X-Postmark-Server-Token': k.serverToken ?? k.apiKey ?? '', Accept: 'application/json' } }, (x) => typeof x.ID === 'number' && text(x.Name));
        return ok('The token works for this server. Saving a template wasn’t tried.', j.Name);
      }
      case 'smtp':
        return unknown('A relay can only be tested by sending an email. Use “Send test email” on a campaign’s Checks page.');

      // ---------- Work, review and pictures ----------
      case 'veeva': {
        const j = await read('Vault', { method: 'POST', url: c.base('/api/v25.3/auth'), form: { username: k.username ?? '', password: k.password ?? '' } }, (x) => x.responseStatus === 'SUCCESS' && text(x.sessionId));
        if (cfg.settings.vaultId && String(j.vaultId) !== String(cfg.settings.vaultId)) fail(`Signed in to Vault ${j.vaultId}, but this connection expects ${cfg.settings.vaultId}.`);
        // Vault lets people without API access sign in, then refuses everything after that.
        await read('Vault', { method: 'GET', url: c.base('/api/v25.3/objects/users/me'), headers: { Authorization: j.sessionId } }, (x) => x.responseStatus === 'SUCCESS');
        return ok('Signed in and read this account. Sending a document wasn’t tried.', `Vault ${j.vaultId}`);
      }
      case 'workfront': {
        const headers = bearer((await imsToken(c, 'openid,AdobeID,profile')).value);
        await read('Workfront', { method: 'GET', url: c.base(`/attask/api/${seg(s(cfg, 'apiVersion') ?? 'v20.0')}/task/search?$$LIMIT=1&fields=ID`), headers }, (j) => Array.isArray(j.data));
        return ok('Signed in and searched tasks.');
      }
      case 'asana': {
        const { data } = await read('Asana', { method: 'GET', url: c.base('/users/me'), headers: bearer(k.accessToken ?? '') }, (j) => text(j.data?.gid));
        return ok('Signed in. Opening a task wasn’t tried.', data.email ?? data.name);
      }
      case 'jira': {
        const email = k.email?.trim() ?? '', token = k.apiToken ?? k.accessToken ?? '';
        const j = await read('Jira', { method: 'GET', url: c.base('/rest/api/3/myself'), headers: { ...(email ? basic(email, token) : bearer(token)), Accept: 'application/json' } }, (x) => text(x.accountId));
        return ok('Signed in. Opening an issue wasn’t tried.', j.emailAddress || j.displayName);
      }
      case 'linear': {
        const key = k.apiKey ?? k.accessToken ?? '', Authorization = key.startsWith('Bearer ') || key.startsWith('lin_api_') ? key : `Bearer ${key}`;
        const { data } = await read('Linear', { method: 'POST', url: c.base('/graphql'), headers: { Authorization }, json: { query: 'query GalleyViewer { viewer { id name email } }' } }, (j) => text(j.data?.viewer?.id));
        return ok('Signed in. Opening an issue wasn’t tried.', data.viewer.email ?? data.viewer.name);
      }
      case 'aem':
        await read('Experience Manager', { method: 'GET', url: c.base('/api/assets.json'), headers: bearer(k.accessToken ?? '') }, (j) => Array.isArray(j.class) && (Array.isArray(j.entities) || !!j.properties));
        return ok('The token works and can list folders.');
      case 'wordpress': {
        const j = await read('WordPress', { method: 'GET', url: c.base('/?rest_route=%2Fwp%2Fv2%2Fusers%2Fme&context=edit'), headers: basic(k.username ?? '', k.applicationPassword ?? '') }, (x) => typeof x.id === 'number' && !!x.capabilities);
        if (!j.capabilities.edit_pages) fail('This WordPress user can’t edit pages.');
        return ok('Signed in as someone who can edit pages. Saving a draft wasn’t tried.', String(j.name ?? k.username ?? ''));
      }

      // ---------- People and mailboxes ----------
      case 'bamboohr':
        await read('BambooHR', { method: 'GET', url: c.base('/api/v1/employees?fields=workEmail&page%5Blimit%5D=1'), headers: { ...basic(k.apiKey ?? '', 'x'), Accept: 'application/json' } }, (j) => Array.isArray(j.data) && !!j.meta);
        return ok('The key works and can read employees.');
      case 'googledirectory': {
        const account = serviceAccount(k.serviceAccountKey ?? '') ?? fail(NO_KEY), admin = String(cfg.settings.adminEmail ?? '').trim() || fail('The Google Workspace directory needs an administrator’s email address.');
        const { value } = await delegated(c, account, admin, GOOGLE_DIRECTORY_SCOPE, 'Google does not know this administrator, or the service account key is invalid.');
        await read('Google', { method: 'GET', url: c.base('/admin/directory/v1/users?customer=my_customer&maxResults=1&fields=kind,users(id)'), headers: bearer(value) }, (j) => j.kind === 'admin#directory#users');
        return ok('Signed in and read the directory.', admin);
      }
      case 'entra': {
        const dir = String(cfg.settings.directoryId ?? '').trim(); if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(dir)) fail('The directory (tenant) ID is not complete.');
        const headers = await signIn('Microsoft', { method: 'POST', url: c.auth(`/${seg(dir)}/oauth2/v2.0/token`), form: { grant_type: 'client_credentials', client_id: k.clientId ?? '', client_secret: k.clientSecret ?? '', scope: 'https://graph.microsoft.com/.default' } });
        await read('Microsoft', { method: 'GET', url: c.base('/v1.0/users?$top=1&$select=id'), headers }, (j) => Array.isArray(j.value) && /\$metadata#users/.test(String(j['@odata.context'])));
        return ok('Signed in and read the directory.', dir);
      }
      case 'workday': {
        const tenant = String(cfg.settings.tenant ?? '').trim(); if (!/^[a-zA-Z0-9._-]+$/.test(tenant)) fail('Workday needs a valid tenant name.');
        await read('Workday', { method: 'GET', url: c.base(`/ccx/api/v1/${seg(tenant)}/workers?limit=1`), headers: { ...bearer(k.accessToken ?? k.apiToken ?? ''), Accept: 'application/json' } }, (j) => Array.isArray(j.data) && (typeof j.total === 'number' || !!(j.data[0]?.id ?? j.data[0]?.workerId)));
        return ok('The token works and can read workers.', tenant);
      }
      case 'rippling':
        await read('Rippling', { method: 'GET', url: c.base('/platform/api/employees?limit=1'), headers: { ...bearer(k.apiToken ?? k.accessToken ?? ''), Accept: 'application/json' } }, (j) => [j, j.results, j.data].some((x) => Array.isArray(x) && x.every((p) => text(p?.id))));
        return ok('The token works and can read employees.');
      case 'okta':
        await read('Okta', { method: 'GET', url: c.base('/api/v1/users?limit=1'), headers: { Authorization: `SSWS ${k.apiToken ?? k.accessToken ?? ''}`, Accept: 'application/json' } }, (j) => Array.isArray(j) && text(j[0]?.id));
        return ok('The token works and can read people.');
      case 'gmail': {
        const account = serviceAccount(k.serviceAccountKey ?? '') ?? fail(NO_KEY), mailbox = s(cfg, 'probeEmail');
        if (!mailbox) return unknown('Google lets Galley try this only on a real mailbox. Send a signature to its pilot group to test it.');
        const { value } = await delegated(c, account, mailbox, GMAIL_SCOPE, 'Google does not know this mailbox, or the service account key is invalid.');
        await read('Gmail', { method: 'GET', url: c.base('/gmail/v1/users/me/settings/sendAs'), headers: bearer(value) }, (j) => Array.isArray(j.sendAs) && j.sendAs.some((x: any) => String(x?.sendAsEmail).toLowerCase() === mailbox.toLowerCase()));
        return ok('Opened this mailbox’s signature settings. Changing them wasn’t tried.', mailbox);
      }

      // ---------- Chat and previews ----------
      case 'slack': {
        if (!k.botToken) return unknown(WEBHOOK);
        const j = await read('Slack', { method: 'POST', url: c.base('/api/auth.test'), headers: bearer(k.botToken) }, (x) => x.ok === true && text(x.team_id));
        return ok('Signed in. Posting to the channel wasn’t tried.', j.team);
      }
      case 'teams':
        return unknown(WEBHOOK);
      case 'litmus':
        return unknown('Galley can’t test this without ordering a preview. Use “Run real-device captures” on a campaign’s Checks page.');
      case 'eoa':
        await read('Email on Acid', { method: 'GET', url: c.base('/v5/auth'), headers: basic(k.apiKey ?? '', k.password ?? '') }, (j) => j.success === true);
        return ok('The key and password work. Ordering a preview wasn’t tried.');
    }
  } catch (e) {
    return done('failed', e instanceof Error ? e.message : 'The check failed.');
  }
}

export interface LlmVerifyInput {
  provider: 'anthropic' | 'openai' | 'google' | 'gemini' | 'compatible' | 'mock';
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
}
/** `model` is set only when the provider confirmed it. */
export interface LlmVerifyResult { ok: boolean; state: VerifyResult['state']; provider: LlmVerifyInput['provider']; latencyMs: number; detail: string; model?: string }

/** Asks a model provider about the key and the chosen model, by name. Nothing is written, so it costs nothing and doesn't show that the model answers. */
export async function verifyLlmConnection(input: LlmVerifyInput): Promise<LlmVerifyResult> {
  const started = Date.now(), { provider, apiKey } = input, model = input.model?.replace(/^models\//, '');
  const finish = (state: VerifyResult['state'], detail: string, confirmed?: string): LlmVerifyResult => ({ ok: state === 'ok', state, provider, latencyMs: Math.max(0, Date.now() - started), detail: redact(detail, [apiKey]), ...(confirmed ? { model: confirmed } : {}) });
  if (provider === 'mock') return finish('ok', 'The sample writer is part of Galley, so there is nothing to connect.');

  const { name, start, list } = { anthropic: { name: 'Anthropic', start: 'https://api.anthropic.com', list: '/v1/models' }, openai: { name: 'OpenAI', start: 'https://api.openai.com/v1', list: '/models' }, google: { name: 'Google', start: 'https://generativelanguage.googleapis.com', list: '/v1beta/models' }, gemini: { name: 'Google', start: 'https://generativelanguage.googleapis.com', list: '/v1beta/models' }, compatible: { name: 'This server', start: '', list: '/models' } }[provider];
  const base = input.baseUrl?.replace(/\/+$/, '') ?? start, hosted = provider !== 'compatible';
  if (hosted && !apiKey) return finish('failed', `${name} needs an API key.`);
  if (!base) return finish('failed', 'Enter the endpoint address.');
  const key: Record<string, string> = !apiKey ? {} : provider === 'anthropic' ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } : provider === 'google' || provider === 'gemini' ? { 'x-goog-api-key': apiKey } : bearer(apiKey);

  try {
    // Lists come in pages and can leave a model out, so the big providers are asked about it by name.
    const r = await safeFetch(`${base}${list}${hosted && model ? `/${seg(model)}` : ''}`, { headers: { Accept: 'application/json', ...key }, timeoutMs: input.timeoutMs ?? PROBE_TIMEOUT_MS }), j = r.json;
    if (r.status === 401 || r.status === 403) return finish('failed', `${name} rejected the API key.`);
    if (r.status === 404 && hosted && model) return finish('failed', `${name} doesn’t offer “${model}” to this account. Check the model name.`);
    if (r.status < 200 || r.status > 299) return finish('failed', `${name} refused: ${reason(j) ?? `HTTP ${r.status}`}`);
    const listed = j?.data ?? j?.models, elsewhere = 'Something answered at this address, but not the way a model provider does. Check the address.';
    if (!model || !hosted) {
      if (!Array.isArray(listed)) return finish('failed', elsewhere);
      if (!model) return finish('ok', `${name} ${apiKey ? 'accepts this key' : 'answered with a list of models'}. No model was named, so none was checked.`);
      return listed.some((m: any) => m?.id === model || m?.name === model) ? finish('ok', `${name} lists “${model}”. It wasn’t asked to write anything.`, model) : finish('not_checked', `${name} answered, but “${model}” isn’t on its list. Save it, then use “Test saved writer” to find out.`);
    }
    if (!(provider === 'anthropic' ? j?.type === 'model' && text(j.id) : provider === 'openai' ? j?.object === 'model' && text(j.id) : text(j?.name) && j.name.startsWith('models/'))) return finish('failed', elsewhere);
    // Anthropic keeps retired models on record, and they no longer answer.
    if (j.lifecycle === 'retired') return finish('failed', `${name} has retired “${model}”. Choose another model.`);
    return finish('ok', `${name} accepts this key and offers “${model}”. It wasn’t asked to write anything.`, model);
  } catch (e) {
    return finish('failed', e instanceof Error ? e.message : 'The check failed.');
  }
}
