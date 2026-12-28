import type { Declined } from '@galley/governance';

export interface ApiErrorBody { code: string; message: string; details?: unknown }
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); this.name = 'ApiError'; }
  get declined(): Declined[] { const d = (this.details as { declined?: Declined[] } | null)?.declined; return Array.isArray(d) ? d : []; }
}
/** Where a request's API token comes from. HTTP and stdio differ only here. */
export interface Session {
  source: 'http-bearer' | 'environment' | 'device-sign-in' | 'none';
  token(): Promise<string | null>;
  /** Called when the API refuses the token, so a cached one is not used again. */
  rejected(): Promise<void>;
  /** Present only where this server signs the person in itself (stdio). */
  signIn?(): Promise<{ url: string; code: string; expiresInSeconds: number }>;
}
type Query = Record<string, string | number | undefined>;

/** A thin client. Every rule is enforced by the API as the signed-in person; nothing is decided here. */
export class Api {
  constructor(readonly baseUrl: string, readonly session: Session) {}
  async request<T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, query?: Query): Promise<T> {
    const token = await this.session.token();
    if (!token) throw new ApiError(401, 'UNAUTHENTICATED', 'Nobody is signed in.');
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    let r: Response;
    try { r = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) }); }
    catch { throw new ApiError(0, 'UNREACHABLE', 'Galley could not be reached.'); }
    const json = (await r.json().catch(() => null)) as (T & { error?: ApiErrorBody }) | null;
    if (r.ok && json) return json;
    if (r.status === 401) await this.session.rejected();
    throw new ApiError(r.status, json?.error?.code ?? 'INTERNAL', json?.error?.message ?? `Galley returned an unexpected response (${r.status}).`, json?.error?.details);
  }
  get = <T = any>(path: string, query?: Query) => this.request<T>('GET', path, undefined, query);
  post = <T = any>(path: string, body: unknown = {}) => this.request<T>('POST', path, body);
  patch = <T = any>(path: string, body: unknown) => this.request<T>('PATCH', path, body);
  /** Reads a shared render file. Only ever from Galley itself. */
  async file(url: string): Promise<Buffer | null> {
    if (new URL(url).origin !== new URL(this.baseUrl).origin) return null;
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    return r?.ok ? Buffer.from(await r.arrayBuffer()) : null;
  }
}
/** Path segments come from the model, so they are always escaped. */
export const seg = (s: string | number) => encodeURIComponent(String(s));
