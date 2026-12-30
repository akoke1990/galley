import { Client, bearer, seg } from './http.js';
import type { ConnectionConfig, RenderVendorConnector } from './types.js';

const mapStatus = (raw: unknown): 'queued' | 'running' | 'done' | 'failed' => {
  const v = String(raw ?? '').toLowerCase();
  if (['complete', 'completed', 'done', 'finished', 'available'].includes(v)) return 'done';
  if (['error', 'failed', 'bounced', 'cancelled', 'canceled'].includes(v)) return 'failed';
  if (['processing', 'running', 'in_progress', 'rendering'].includes(v)) return 'running';
  return 'queued';
};

const defaultClients = (cfg: ConnectionConfig): string[] | undefined => {
  const raw = cfg.settings.clients;
  if (Array.isArray(raw)) { const list = raw.map(String).filter(Boolean); return list.length ? list : undefined; }
  if (typeof raw === 'string' && raw.trim()) return raw.split(',').map((x) => x.trim()).filter(Boolean);
  return undefined;
};

/** Litmus real-device preview adapter (/v1/email_tests). Supports Basic auth (apiKey / password) or Bearer token. */
export function litmus(cfg: ConnectionConfig): RenderVendorConnector {
  const headers = (): Record<string, string> => {
    if (cfg.credentials.accessToken) return bearer(cfg.credentials.accessToken);
    const user = cfg.credentials.username || cfg.credentials.apiKey || '', pass = cfg.credentials.password ?? '';
    return { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` };
  };
  const call = async (c: Client, method: string, path: string, json?: unknown) => {
    const r = await c.request({ method, url: c.base(path), headers: headers(), ...(json !== undefined ? { json } : {}) });
    if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', `Litmus sign-in failed: ${r.json?.message ?? r.json?.error ?? `HTTP ${r.status}`}`);
    if (r.status < 200 || r.status > 299) throw c.error(r.status, undefined, `Litmus: ${r.json?.message ?? r.json?.error ?? `HTTP ${r.status}`}`);
    return r.json;
  };
  return {
    provider: 'litmus',
    async submit({ name, subject, html, clients }) {
      const c = new Client(cfg), apps = clients?.length ? clients : defaultClients(cfg);
      const r = await call(c, 'POST', '/v1/email_tests', { name, subject, html, ...(apps?.length ? { applications: apps } : {}) });
      const st = mapStatus(r?.state ?? r?.status);
      const previewUrl = r?.preview_url ?? r?.previewUrl ?? r?.url;
      return { testId: String(r?.id ?? r?.test_id), status: st === 'failed' ? 'queued' : st, ...(previewUrl ? { previewUrl: String(previewUrl) } : {}) };
    },
    async status(testId) {
      const r = await call(new Client(cfg), 'GET', `/v1/email_tests/${seg(testId)}`);
      const raw = Array.isArray(r?.captures) ? r.captures : Array.isArray(r?.results) ? r.results : [];
      const captures = (raw as Record<string, any>[]).map((x) => ({
        client: String(x.client ?? x.application_name ?? x.application ?? x.id ?? 'unknown'),
        imageUrl: String(x.imageUrl ?? x.image_url ?? x.fullpage_image ?? x.full_image ?? ''),
        status: String(x.status ?? x.state ?? 'queued'),
      }));
      return { testId: String(r?.id ?? testId), status: mapStatus(r?.state ?? r?.status), captures };
    },
  };
}

/** Email on Acid real-device preview adapter (/v5/email/tests). Uses HTTP Basic Auth (apiKey:password). */
export function eoa(cfg: ConnectionConfig): RenderVendorConnector {
  const auth = { Authorization: `Basic ${Buffer.from(`${cfg.credentials.apiKey ?? ''}:${cfg.credentials.password ?? ''}`).toString('base64')}` };
  const call = async (c: Client, method: string, path: string, json?: unknown) => {
    const r = await c.request({ method, url: c.base(path), headers: auth, ...(json !== undefined ? { json } : {}) });
    if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', `Email on Acid sign-in failed: ${r.json?.error?.message ?? r.json?.message ?? `HTTP ${r.status}`}`);
    if (r.status < 200 || r.status > 299) throw c.error(r.status, undefined, `Email on Acid: ${r.json?.error?.message ?? r.json?.message ?? `HTTP ${r.status}`}`);
    return r.json;
  };
  return {
    provider: 'eoa',
    async submit({ name, subject, html, clients }) {
      const c = new Client(cfg), list = clients?.length ? clients : defaultClients(cfg);
      const r = await call(c, 'POST', '/v5/email/tests', { subject, html, reference_id: name, ...(list?.length ? { clients: list } : {}) });
      const st = mapStatus(r?.status);
      const previewUrl = r?.preview_url ?? r?.previewUrl ?? r?.url;
      return { testId: String(r?.id), status: st === 'failed' ? 'queued' : st, ...(previewUrl ? { previewUrl: String(previewUrl) } : {}) };
    },
    async status(testId) {
      const r = await call(new Client(cfg), 'GET', `/v5/email/tests/${seg(testId)}/results`);
      const entries: Record<string, any>[] = Array.isArray(r?.captures)
        ? r.captures
        : Array.isArray(r)
          ? r
          : r && typeof r === 'object'
            ? Object.entries(r as Record<string, any>).filter(([k]) => !['id', 'status', 'testId'].includes(k)).map(([k, v]) => (typeof v === 'object' && v ? { client: k, ...v } : { client: k }))
            : [];
      const captures = entries.map((x) => ({
        client: String(x.display_name ?? x.client ?? x.id ?? 'unknown'),
        imageUrl: String(x.imageUrl ?? x.image_url ?? x.screenshots?.default ?? x.screenshots?.full ?? ''),
        status: String(x.status ?? 'queued'),
      }));
      let overall: 'queued' | 'running' | 'done' | 'failed';
      if (r?.status) overall = mapStatus(r.status);
      else if (!captures.length) overall = 'queued';
      else if (captures.every((x) => mapStatus(x.status) === 'done')) overall = 'done';
      else if (captures.every((x) => mapStatus(x.status) === 'failed')) overall = 'failed';
      else if (captures.some((x) => ['running', 'done'].includes(mapStatus(x.status)))) overall = 'running';
      else overall = 'queued';
      return { testId: String(r?.id ?? testId), status: overall, captures };
    },
  };
}
