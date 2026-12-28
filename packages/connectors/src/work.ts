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
