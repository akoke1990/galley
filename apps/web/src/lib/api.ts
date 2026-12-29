'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Declined } from '@galley/governance';
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details: unknown) { super(message); }
  get declined(): Declined[] { return (this.details as { declined?: Declined[] } | null)?.declined ?? []; }
}
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export async function api<T>(method: Method, path: string, body?: unknown): Promise<T> { const json = await whole<{ data?: T }>(method, path, body); return (json && 'data' in json ? json.data : json) as T; }
/** The answer with everything around it, such as how many more there are. */
export async function whole<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  const r = await fetch(`/api${path}`, { method, headers: body && !form ? { 'content-type': 'application/json' } : {}, ...(body ? { body: form ? body : JSON.stringify(body) } : {}) });
  const json = (await r.json().catch(() => null)) as { error?: { code: string; message: string; details: unknown } | string; error_description?: string } | null;
  if (!r.ok) {
    const e = json?.error;
    if (r.status === 401 && !location.pathname.startsWith('/login') && !location.pathname.startsWith('/share') && !location.pathname.startsWith('/my-signature') && !location.pathname.startsWith('/set-password')) location.assign(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
    throw new ApiError(r.status, typeof e === 'object' ? e.code : 'ERROR', typeof e === 'object' ? e.message : json?.error_description ?? 'Something went wrong. Try again.', typeof e === 'object' ? e.details : null);
  }
  return json as T;
}
export const get = <T,>(p: string) => api<T>('GET', p), post = <T,>(p: string, b: unknown = {}) => api<T>('POST', p, b), patch = <T,>(p: string, b: unknown) => api<T>('PATCH', p, b), put = <T,>(p: string, b: unknown) => api<T>('PUT', p, b);
/** Loads a path and keeps the last good value while it reloads. `keep` leaves the last answer on screen while the next one loads, so a search or a filter does not blank the page. `stale` says so. */
export const useData = <T,>(path: string | null, keep = false) => useLoad<T>(path, get, keep);
/** The same for a page of a longer list, with its counts. */
export const useList = <T, M>(path: string | null, keep = false) => useLoad<{ data: T[]; meta: M }>(path, list, keep);
const list = <T,>(p: string) => whole<T>('GET', p);
function useLoad<T>(path: string | null, load: <X>(p: string) => Promise<X>, keep = false) {
  const [state, set] = useState<{ data?: T; error?: string; path?: string }>({}), seq = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return undefined; const mine = ++seq.current;
    try { const data = await load<T>(path); if (mine === seq.current) set({ data, path }); return data; } catch (e) { if (mine === seq.current) set((s) => ({ ...(s.path === path ? s : {}), error: (e as Error).message, path })); return undefined; }
  }, [path, load]);
  useEffect(() => { void reload(); }, [reload]);
  return { data: state.path === path || (keep && path) ? state.data : undefined, stale: state.path !== path, error: state.path === path ? state.error : undefined, reload, setData: (data: T) => { seq.current++; set({ data, path: path ?? undefined }); } };
}
