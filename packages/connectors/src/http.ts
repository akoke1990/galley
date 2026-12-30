import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { guardOptions, isLoopback } from './guard.js';
import type { ConnectionConfig, EmailMetrics, MissingDependency, ProviderId, RequestLog } from './types.js';

export class ConnectorError extends Error {
  readonly missing?: MissingDependency[];
  /** Set when something was left on the platform anyway, so the next try updates it instead of adding another. */
  externalId?: string;
  constructor(readonly provider: ProviderId | 'mcp', readonly status: number, readonly vendorCode: string | undefined, message: string, missing?: MissingDependency[]) {
    super(message);
    this.name = 'ConnectorError';
    if (missing) this.missing = missing;
  }
}

export const ConnectorErrorOf = (provider: ProviderId, code: string, message: string) => new ConnectorError(provider, 0, code, message);

const TIMEOUT_MS = 30_000, MAX_WAIT_MS = 30_000, ATTEMPTS = 3, MAX_BYTES = 20 * 1024 * 1024;
export interface Res { status: number; headers: http.IncomingHttpHeaders; body: Buffer; text: string; json: any }
export interface Req {
  method: string;
  url: string;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  multipart?: FormData;
  contentType?: string;
}

/**
 * Uses node:http rather than fetch for two reasons: fetch always adds "Accept: *\/*", which Journey Optimizer
 * documents as an error on writes, and node:http never follows redirects, so credentials stay on the configured host.
 * Outside this computer, the address is checked again while connecting, so a name that starts to point inside the network is refused.
 */
function send(url: URL, method: string, headers: Record<string, string>, body: Buffer | undefined, timeoutMs: number): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, { method, headers: { ...headers, ...(body ? { 'Content-Length': String(body.length) } : {}) }, signal: AbortSignal.timeout(timeoutMs), ...guardOptions(url) }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) res.destroy(new Error('Response too large')); else chunks.push(c); });
      res.on('error', reject);
      res.on('end', () => {
        const all = Buffer.concat(chunks), text = all.toString('utf8');
        let json: unknown;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: all, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** One client per connector call. Keeps a request log without query strings or headers, so it is safe to store. */
export class Client {
  readonly log: RequestLog[] = [];
  constructor(readonly cfg: ConnectionConfig) {
    for (const u of [cfg.baseUrl, cfg.authUrl]) if (u) this.check(u);
  }
  private check(raw: string): URL {
    let u: URL;
    try { u = new URL(raw); } catch { throw this.error(0, 'CONFIG', 'The connection address is not a valid URL.'); }
    if (u.username || u.password) throw this.error(0, 'CONFIG', 'Do not put credentials in the connection address.');
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u))) throw this.error(0, 'CONFIG', 'Connections must use https.');
    return u;
  }
  /** Vendors sometimes echo input back, so known secrets are removed from every message. */
  error(status: number, code: string | undefined, message: string, missing?: MissingDependency[]): ConnectorError {
    let m = message;
    for (const v of Object.values(this.cfg.credentials)) if (v && v.length > 3) m = m.split(v).join('[redacted]');
    return new ConnectorError(this.cfg.provider, status, code, m.slice(0, 2000), missing);
  }
  base(path: string) { return this.cfg.baseUrl.replace(/\/+$/, '') + path; }
  auth(path: string) { return (this.cfg.authUrl ?? this.cfg.baseUrl).replace(/\/+$/, '') + path; }

  async request(r: Req): Promise<Res> {
    const url = this.check(r.url), headers = { ...r.headers };
    let body: Buffer | undefined;
    if (r.json !== undefined) { body = Buffer.from(JSON.stringify(r.json)); headers['Content-Type'] = r.contentType ?? 'application/json'; }
    else if (r.form) { body = Buffer.from(new URLSearchParams(r.form).toString()); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    else if (r.multipart) { const x = new Response(r.multipart); body = Buffer.from(await x.arrayBuffer()); headers['Content-Type'] = x.headers.get('content-type')!; }
    for (let attempt = 1; ; attempt++) {
      let res: Res;
      try { res = await send(url, r.method, headers, body, Number(this.cfg.settings.timeoutMs) || TIMEOUT_MS); }
      catch (e) {
        const timeout = (e as Error).name === 'TimeoutError' || (e as { cause?: Error }).cause?.name === 'TimeoutError';
        throw this.error(0, timeout ? 'TIMEOUT' : 'NETWORK', timeout ? 'The platform did not answer in time.' : `Could not reach the platform (${(e as { code?: string }).code ?? 'network error'}).`);
      }
      this.log.push({ method: r.method, path: url.pathname, status: res.status });
      if (res.status >= 300 && res.status < 400) throw this.error(res.status, 'REDIRECT', 'The platform answered with a redirect. Check the connection address.');
      if (res.status !== 429 || attempt >= ATTEMPTS) return res;
      const after = res.headers['retry-after'], secs = Number(after), wait = after === undefined ? 1000 * attempt : Number.isFinite(secs) ? secs * 1000 : Date.parse(after) - Date.now();
      // A longer wait than the cap is returned to the caller instead of retried too early.
      if (wait > MAX_WAIT_MS) return res;
      await new Promise((ok) => setTimeout(ok, Math.max(0, wait || 0)));
    }
  }
}

const tokens = new Map<string, { value: string; expires: number }>();
/** Caches a token until shortly before it expires. A rejected token is replaced once. */
export async function withToken(c: Client, fetchToken: () => Promise<{ value: string; seconds: number }>, call: (token: string) => Promise<Res>, rejected: (r: Res) => boolean = (r) => r.status === 401): Promise<Res> {
  const key = createHash('sha256').update(JSON.stringify([c.cfg.provider, c.cfg.baseUrl, c.cfg.authUrl, c.cfg.credentials])).digest('hex');
  const get = async () => {
    const have = tokens.get(key);
    if (have && have.expires > Date.now()) return have.value;
    const t = await fetchToken();
    tokens.set(key, { value: t.value, expires: Date.now() + Math.max(0, t.seconds - 60) * 1000 });
    return t.value;
  };
  const first = await call(await get());
  if (!rejected(first)) return first;
  tokens.delete(key);
  return call(await get());
}
export const clearTokenCache = () => tokens.clear();
export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
export const seg = encodeURIComponent;

/** Adobe IMS server-to-server token, shared by Journey Optimizer and Workfront. */
export async function imsToken(c: Client, defaultScope: string): Promise<{ value: string; seconds: number }> {
  const k = c.cfg.credentials;
  const r = await c.request({ method: 'POST', url: c.auth('/ims/token/v3'), form: { client_id: k.clientId ?? '', client_secret: k.clientSecret ?? '', grant_type: 'client_credentials', scope: String(c.cfg.settings.scope ?? defaultScope) } });
  if (r.status !== 200 || !r.json?.access_token) throw c.error(r.status, r.json?.error ?? 'AUTH', `Adobe sign-in failed: ${r.json?.error_description ?? r.json?.error ?? 'unexpected response'}.`);
  return { value: r.json.access_token, seconds: Number(r.json.expires_in) || 3600 };
}

/** Adds up a platform's rows of counts, by the names it uses. Refuses a count that is missing or isn't a whole number. */
export function tally(c: Client, platform: string, rows: Record<string, unknown>[], names: Record<keyof EmailMetrics, string>): EmailMetrics {
  const sum = (k: keyof EmailMetrics) => rows.reduce((total, row) => {
    const v = row?.[names[k]];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw c.error(0, 'NO_COUNT', `${platform} left out “${names[k]}”, so Galley can’t use these results.`);
    return total + v;
  }, 0);
  return { sent: sum('sent'), opens: sum('opens'), clicks: sum('clicks'), unsubscribes: sum('unsubscribes'), bounces: sum('bounces') };
}
