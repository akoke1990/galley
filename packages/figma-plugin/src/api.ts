import type { BrandBook, LibraryConfig, ModuleDef } from '@galley/ast';
import type { Declined } from '@galley/governance';
import type { FigmaModuleExport, Session } from './types.js';

declare const __API_BASE__: string;
export const API = __API_BASE__;
const SCOPE = 'libraries:read emails:read emails:write images:write dam:read';
export class ApiError extends Error { constructor(message: string, readonly status: number, readonly code?: string) { super(message); } }
export interface Library { id: string; key: string; name: string; config: LibraryConfig; brand: BrandBook; modules: ModuleDef[] }
export interface Draft { email: { id: string; name: string; editUrl: string }; applied: string[]; declined: Declined[] }
interface Pairing { device_code: string; user_code: string; verification_uri: string; verification_uri_complete?: string; interval?: number; expires_in: number }

const readJson = async (r: Response): Promise<Record<string, unknown>> => { try { return (await r.json()) as Record<string, unknown>; } catch { return {}; } };
function problem(status: number, b: Record<string, unknown>): ApiError {
  const e = b.error as { message?: string; code?: string } | string | undefined, first = (b.errors as { title?: string; message?: string }[] | undefined)?.[0];
  const message = (typeof e === 'object' ? e.message : undefined) ?? (b.error_description as string | undefined) ?? (b.message as string | undefined) ?? first?.title ?? first?.message ?? `Galley returned an error (${status}).`;
  return new ApiError(message, status, typeof e === 'string' ? e : (e?.code ?? (b.code as string | undefined)));
}
async function send(path: string, init: RequestInit): Promise<Response> {
  try { return await fetch(API + path, { ...init, credentials: 'omit' }); } catch { throw new ApiError(`Can't reach Galley at ${API}. Check that it is running and that you are online.`, 0); }
}
const form = (path: string, body: Record<string, string>) => send(path, { method: 'POST', body: new URLSearchParams(body) });
const wait = (s: number, signal: AbortSignal) => new Promise<void>((ok, no) => { const t = setTimeout(ok, s * 1000); signal.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('Cancelled', 'AbortError')); }, { once: true }); });

/** Device pairing (RFC 8628). A Figma plugin can't receive a browser redirect, so the person confirms a code instead. */
export async function pair(show: (p: Pairing) => void, signal: AbortSignal): Promise<Session> {
  const reg = await send('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Galley for Figma', redirect_uris: [], grant_types: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token'], response_types: [], token_endpoint_auth_method: 'none', scope: SCOPE }) }), client = await readJson(reg);
  if (!reg.ok) throw problem(reg.status, client);
  const clientId = String(client.client_id), start = await form('/oauth/device', { client_id: clientId, scope: SCOPE }), body = await readJson(start);
  if (!start.ok) throw problem(start.status, body);
  const p = body as unknown as Pairing, ends = Date.now() + p.expires_in * 1000;
  show(p);
  for (let interval = p.interval ?? 5; Date.now() < ends; ) {
    await wait(interval, signal);
    const r = await form('/oauth/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: p.device_code, client_id: clientId }), t = await readJson(r);
    if (r.ok) return { clientId, accessToken: String(t.access_token), ...(t.refresh_token ? { refreshToken: String(t.refresh_token) } : {}) };
    if (t.error === 'slow_down') interval += 5;
    else if (t.error === 'access_denied') throw new ApiError('The connection was declined in the browser.', 403);
    else if (t.error === 'expired_token') break;
    else if (t.error !== 'authorization_pending') throw problem(r.status, t);
  }
  throw new ApiError('The code expired. Start again to get a new one.', 400);
}

export class Client {
  #refreshing: Promise<boolean> | null = null;
  constructor(private session: Session, private readonly changed: (s: Session | null) => void) {}
  /** Refresh tokens are single use, so parallel requests share one refresh. */
  async #refresh(): Promise<boolean> {
    if (!this.session.refreshToken) return false;
    const r = await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: this.session.refreshToken, client_id: this.session.clientId });
    if (!r.ok) return false;
    const t = await readJson(r);
    this.session = { ...this.session, accessToken: String(t.access_token), ...(t.refresh_token ? { refreshToken: String(t.refresh_token) } : {}) };
    this.changed(this.session);
    return true;
  }
  async #raw(path: string, init: RequestInit = {}): Promise<Response> {
    const go = () => send(path, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${this.session.accessToken}` } });
    let r = await go();
    if (r.status === 401) {
      this.#refreshing ??= this.#refresh().finally(() => { this.#refreshing = null; });
      if (await this.#refreshing) r = await go();
      if (r.status === 401) { this.changed(null); throw new ApiError('Your connection has ended. Connect to Galley again.', 401); }
    }
    return r;
  }
  async #json<T>(path: string, init?: RequestInit): Promise<T> { const r = await this.#raw(path, init), b = await readJson(r); if (!r.ok) throw problem(r.status, b); return b.data as T; }
  #post<T>(path: string, body: unknown) { return this.#json<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  libraries() { return this.#json<{ id: string; key: string; name: string }[]>('/v1/libraries'); }
  library(id: string) { return this.#json<Library>(`/v1/libraries/${encodeURIComponent(id)}`); }
  validate(libraryId: string, modules: FigmaModuleExport[]) { return this.#post<{ declined: Declined[]; applied: string[] }>('/v1/figma/validate', { libraryId, modules }); }
  draft(libraryId: string, name: string, language: string | undefined, modules: FigmaModuleExport[]) { return this.#post<Draft>('/v1/figma/drafts', { libraryId, name, ...(language ? { language } : {}), modules }); }
  propose(libraryId: string, module: ModuleDef) { return this.#post<unknown>('/v1/figma/modules', { libraryId, module }); }
  upload(name: string, bytes: Uint8Array) {
    const f = new FormData();
    f.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }), `${name.replace(/[^\w-]+/g, '-').slice(0, 60) || 'image'}.png`);
    return this.#json<{ src: string; width: number; height: number; bytes: number }>('/v1/images', { method: 'POST', body: f });
  }
  /** Null when a picture can't be loaded; the layer then shows a gray box. */
  async image(src: string): Promise<Uint8Array | null> {
    try { const r = src.startsWith('asset:') ? await this.#raw(`/a/${encodeURIComponent(src.slice(6))}`) : await fetch(src); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; } catch { return null; }
  }
}
