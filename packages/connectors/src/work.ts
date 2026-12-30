import { Client, bearer, imsToken, seg, withToken, type Req, type Res } from './http.js';
import type { ConnectionConfig, ReviewConnector, WorkConnector } from './types.js';

export function workfront(cfg: ConnectionConfig): WorkConnector {
  const v = String(cfg.settings.apiVersion ?? 'v20.0');
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await withToken(c, () => imsToken(c, 'openid,AdobeID,profile'), (token) => c.request({ ...r, url: c.base(`/attask/api/${seg(v)}${r.path}`), headers: bearer(token) }));
    if (x.status < 200 || x.status > 299 || x.json?.error) throw c.error(x.status, undefined, `Workfront: ${x.json?.error?.message ?? `HTTP ${x.status}`}`);
    return x.json.data;
  };
  return {
    provider: 'workfront',
    async getBrief(id) {
      const d = await call(new Client(cfg), { method: 'GET', path: `/task/${seg(id)}?fields=name,description,parameterValues` });
      // Custom form fields arrive under parameterValues, prefixed "DE:".
      const fields = Object.entries((d.parameterValues ?? {}) as Record<string, unknown>).map(([k, x]) => `${k.replace(/^DE:/, '')}: ${String(x)}`);
      return { id: String(d.ID), title: d.name, text: [d.description, ...fields].filter(Boolean).join('\n\n'), url: `${cfg.baseUrl.replace(/\/+$/, '')}/task/${seg(id)}/overview` };
    },
    async comment(id, text) { await call(new Client(cfg), { method: 'POST', path: '/note', form: { noteObjCode: 'TASK', objID: id, noteText: text } }); },
  };
}

export function asana(cfg: ConnectionConfig): WorkConnector {
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await c.request({ ...r, url: c.base(r.path), headers: bearer(cfg.credentials.accessToken ?? '') });
    if (x.status < 200 || x.status > 299) throw c.error(x.status, undefined, `Asana: ${x.json?.errors?.[0]?.message ?? `HTTP ${x.status}`}`);
    return x.json.data;
  };
  return {
    provider: 'asana',
    async getBrief(id) {
      const d = await call(new Client(cfg), { method: 'GET', path: `/tasks/${seg(id)}?opt_fields=name,notes,permalink_url` });
      return { id: String(d.gid), title: d.name, text: d.notes ?? '', ...(d.permalink_url ? { url: d.permalink_url } : {}) };
    },
    async comment(id, text) { await call(new Client(cfg), { method: 'POST', path: `/tasks/${seg(id)}/stories`, json: { data: { text } } }); },
  };
}

export function veeva(cfg: ConnectionConfig): ReviewConnector {
  const root = '/api/v25.3', set = (k: string, d: string) => String(cfg.settings[k] ?? d);
  const failed = (r: Res) => r.json?.responseStatus !== 'SUCCESS';
  const fail = (c: Client, r: Res) => c.error(r.status, r.json?.errors?.[0]?.type, `Vault: ${r.json?.errors?.[0]?.message ?? r.json?.responseMessage ?? `HTTP ${r.status}`}`);
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await withToken(c, async () => {
      const t = await c.request({ method: 'POST', url: c.base(`${root}/auth`), form: { username: cfg.credentials.username ?? '', password: cfg.credentials.password ?? '' } });
      if (failed(t)) throw fail(c, t);
      // Sign-in can land in a different Vault than the one intended.
      if (cfg.settings.vaultId && String(t.json.vaultId) !== String(cfg.settings.vaultId)) throw c.error(t.status, 'WRONG_VAULT', `Signed in to Vault ${t.json.vaultId}, but this connection expects ${cfg.settings.vaultId}.`);
      return { value: t.json.sessionId, seconds: 20 * 60 };
    }, (session) => c.request({ ...r, url: c.base(root + r.path), headers: { Authorization: session } }), (q) => q.status === 401 || q.json?.errors?.[0]?.type === 'INVALID_SESSION_ID');
    if (failed(x)) throw fail(c, x);
    return x.json;
  };
  return {
    provider: 'veeva',
    async submit({ name, pdf }) {
      const f = new FormData();
      f.set('name__v', name); f.set('type__v', set('documentType', 'Promotional Material')); f.set('lifecycle__v', set('lifecycle', 'Promotional Material Lifecycle'));
      f.set('file', new Blob([Uint8Array.from(pdf)], { type: 'application/pdf' }), 'proof.pdf');
      return { externalId: String((await call(new Client(cfg), { method: 'POST', path: '/objects/documents', multipart: f })).id) };
    },
    async status(id) {
      const { document: d } = await call(new Client(cfg), { method: 'GET', path: `/objects/documents/${seg(id)}` });
      const ok = Array.isArray(cfg.settings.approvedStates) ? cfg.settings.approvedStates.map(String) : ['Approved', 'Approved for Production', 'Approved for Distribution'];
      return { state: d.status__v, approved: ok.includes(d.status__v) };
    },
  };
}

/** Converts an Atlassian Document Format (ADF) tree or plain string into clean plain text for a brief. */
export function adfToText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type?: string; attrs?: Record<string, unknown> }[]; content?: unknown[] };
  if (n.type === 'text') {
    const t = typeof n.text === 'string' ? n.text : '';
    const href = n.marks?.find((m) => m.type === 'link' && typeof m.attrs?.href === 'string')?.attrs?.href as string | undefined;
    return href && !t.includes(href) ? `${t} (${href})` : t;
  }
  if (n.type === 'hardBreak') return '\n';
  if (n.type === 'inlineCard' || n.type === 'blockCard') return String(n.attrs?.url ?? '');
  if (n.type === 'mention') return String(n.attrs?.text ?? '');
  const children = Array.isArray(n.content) ? n.content : [];
  if (n.type === 'bulletList') return children.map((li) => `- ${adfToText(li).replace(/\n+/g, '\n  ')}`).join('\n');
  if (n.type === 'orderedList') return children.map((li, i) => `${i + 1}. ${adfToText(li).replace(/\n+/g, '\n   ')}`).join('\n');
  if (n.type === 'listItem') return children.map(adfToText).filter(Boolean).join('\n');
  if (n.type === 'tableRow') return children.map(adfToText).join(' | ');
  if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'codeBlock' || n.type === 'tableCell' || n.type === 'tableHeader') {
    return children.map(adfToText).join('');
  }
  return children.map(adfToText).filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Jira Cloud / Server REST API v3 (/rest/api/3/issue). Supports Basic (email:apiToken) or Bearer auth. */
export function jira(cfg: ConnectionConfig): WorkConnector {
  const email = cfg.credentials.email?.trim() ?? '', token = cfg.credentials.apiToken ?? cfg.credentials.accessToken ?? '';
  const authHeader = (): Record<string, string> => (email ? { Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` } : bearer(token));
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await c.request({ ...r, url: c.base(r.path), headers: { ...authHeader(), Accept: 'application/json', ...r.headers } });
    const msg = x.json?.errorMessages?.[0] ?? (x.json?.errors ? Object.values(x.json.errors).join('; ') : undefined) ?? x.json?.message;
    if (x.status === 401 || x.status === 403) throw c.error(x.status, 'AUTH', `Jira sign-in failed: ${msg ?? `HTTP ${x.status}`}`);
    if (x.status < 200 || x.status > 299) throw c.error(x.status, undefined, `Jira: ${msg ?? `HTTP ${x.status}`}`);
    return x.json;
  };
  return {
    provider: 'jira',
    async getBrief(id) {
      const d = await call(new Client(cfg), { method: 'GET', path: `/rest/api/3/issue/${seg(id)}?fields=summary,description` });
      const key = String(d?.key ?? d?.id ?? id);
      return {
        id: key,
        title: String(d?.fields?.summary ?? ''),
        text: adfToText(d?.fields?.description),
        url: `${cfg.baseUrl.replace(/\/+$/, '')}/browse/${seg(key)}`,
      };
    },
    async comment(id, text) {
      const paras = text.split(/\n{2,}/).filter((p) => p.length > 0);
      const body = {
        type: 'doc',
        version: 1,
        content: (paras.length ? paras : [text]).map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })),
      };
      await call(new Client(cfg), { method: 'POST', path: `/rest/api/3/issue/${seg(id)}/comment`, json: { body } });
    },
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Linear GraphQL API (/graphql). Accepts both issue identifiers (e.g. MKT-42) and UUIDs. */
export function linear(cfg: ConnectionConfig): WorkConnector {
  const rawKey = cfg.credentials.apiKey ?? cfg.credentials.accessToken ?? '';
  const auth = rawKey.startsWith('Bearer ') || rawKey.startsWith('lin_api_') ? rawKey : `Bearer ${rawKey}`;
  const gql = async (c: Client, query: string, variables: Record<string, unknown>) => {
    const x = await c.request({ method: 'POST', url: c.base('/graphql'), headers: { Authorization: auth }, json: { query, variables } });
    if (x.status === 401 || x.status === 403) throw c.error(x.status, 'AUTH', `Linear sign-in failed: ${x.json?.errors?.[0]?.message ?? `HTTP ${x.status}`}`);
    if (x.status < 200 || x.status > 299) throw c.error(x.status, undefined, `Linear: ${x.json?.errors?.[0]?.message ?? `HTTP ${x.status}`}`);
    if (Array.isArray(x.json?.errors) && x.json.errors.length) {
      const e = x.json.errors[0], code = e?.extensions?.code as string | undefined;
      const status = code === 'AUTHENTICATION_ERROR' ? 401 : code === 'ENTITY_NOT_FOUND' ? 404 : 400;
      throw c.error(status, code, `Linear: ${e?.message ?? 'GraphQL error'}`);
    }
    return x.json?.data;
  };
  return {
    provider: 'linear',
    async getBrief(taskId) {
      const c = new Client(cfg);
      const data = await gql(c, 'query GalleyIssue($id: String!) { issue(id: $id) { id identifier title description url } }', { id: taskId });
      const issue = data?.issue;
      if (!issue) throw c.error(404, 'NOT_FOUND', `Linear: issue "${taskId}" was not found.`);
      return {
        id: String(issue.identifier ?? issue.id),
        title: String(issue.title ?? ''),
        text: String(issue.description ?? ''),
        ...(issue.url ? { url: String(issue.url) } : {}),
      };
    },
    async comment(taskId, text) {
      const c = new Client(cfg);
      let issueId = taskId;
      if (!UUID_RE.test(taskId)) {
        const lookup = await gql(c, 'query GalleyIssueId($id: String!) { issue(id: $id) { id } }', { id: taskId });
        if (!lookup?.issue?.id) throw c.error(404, 'NOT_FOUND', `Linear: issue "${taskId}" was not found.`);
        issueId = String(lookup.issue.id);
      }
      const data = await gql(c, 'mutation GalleyCommentCreate($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id } } }', { issueId, body: text });
      if (!data?.commentCreate?.success) throw c.error(400, 'COMMENT_FAILED', 'Linear did not accept the comment.');
    },
  };
}
