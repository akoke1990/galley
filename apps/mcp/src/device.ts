import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SCOPES } from '@galley/governance';
import { ApiError, type Session } from './client.js';

interface Saved { clientId?: string; access?: string; refresh?: string; expiresAt?: number }
/** Sign-in for stdio, where no host does it. Tokens are kept in a file only this person can read, one per Galley address. */
export function deviceSession(apiUrl: string, dir = process.env.GALLEY_CONFIG_DIR ?? join(homedir(), '.config', 'galley')): Session {
  const file = join(dir, `mcp-${createHash('sha256').update(apiUrl).digest('hex').slice(0, 12)}.json`);
  const load = async (): Promise<Saved> => { try { return JSON.parse(await readFile(file, 'utf8')) as Saved; } catch { return {}; } };
  const save = async (s: Saved) => { await mkdir(dir, { recursive: true, mode: 0o700 }); const tmp = `${file}.${process.pid}`; await writeFile(tmp, JSON.stringify(s), { mode: 0o600 }); await rename(tmp, file); };
  const post = async (path: string, body: object) => { const r = await fetch(new URL(path, apiUrl), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) }).catch(() => { throw new ApiError(0, 'UNREACHABLE', 'Galley could not be reached.'); }); return { ok: r.ok, body: (await r.json().catch(() => ({}))) as Record<string, any> }; };
  const keep = (clientId: string, b: Record<string, any>) => save({ clientId, access: b.access_token, refresh: b.refresh_token, expiresAt: Date.now() + b.expires_in * 1000 });
  /**
   * One process at a time. Several apps can share this file, and using a refresh token twice ends the whole sign-in.
   * A lock left behind by a crash is taken over after 30 seconds, longer than any request made while holding it.
   */
  async function locked<T>(run: () => Promise<T>): Promise<T> {
    const lock = `${file}.lock`;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const until = Date.now() + 40_000; ; await new Promise((r) => setTimeout(r, 100))) {
      try { await (await open(lock, 'wx', 0o600)).close(); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      if (Date.now() - (await stat(lock).then((s) => s.mtimeMs, () => Date.now())) > 30_000) await rm(lock, { force: true });
      else if (Date.now() > until) throw new ApiError(0, 'UNREACHABLE', 'Another app is still signing in to Galley. Try again.');
    }
    try { return await run(); } finally { await rm(lock, { force: true }); }
  }
  const fresh = (s: Saved) => (s.access && (s.expiresAt ?? 0) > Date.now() + 30_000 ? s.access : null);
  let refreshing: Promise<string | null> | null = null, polling: symbol | null = null, last: string | null = null;
  async function current(): Promise<string | null> {
    const s = await load();
    if (fresh(s) || !s.refresh) return fresh(s);
    return locked(async () => {
      const now = await load();
      if (fresh(now) || !now.refresh || !now.clientId) return fresh(now);
      const r = await post('/oauth/token', { grant_type: 'refresh_token', client_id: now.clientId, refresh_token: now.refresh });
      if (r.ok) { await keep(now.clientId, r.body); return r.body.access_token as string; }
      // Only a definite no ends the sign-in. A busy or failing server must not.
      if (r.body.error !== 'invalid_grant') throw new ApiError(0, 'UNREACHABLE', 'Galley could not renew the sign-in just now. Try again shortly.');
      await save({ clientId: now.clientId });
      return null;
    });
  }
  return {
    source: 'device-sign-in',
    token: () => (refreshing ??= current().then((t) => (last = t)).finally(() => { refreshing = null; })),
    rejected: () => locked(async () => { const s = await load(); if (s.access && s.access === last) await save({ ...s, access: undefined, expiresAt: 0 }); }),
    async signIn() {
      let { clientId } = await load(), d = clientId ? await post('/oauth/device', { client_id: clientId, scope: SCOPES.join(' ') }) : { ok: false, body: {} as Record<string, any> };
      if (!d.ok) {
        const c = await post('/oauth/register', { client_name: 'Galley MCP (local)', scope: SCOPES.join(' ') });
        if (!c.ok) throw new ApiError(400, 'UPSTREAM', 'Sign-in could not be started.');
        clientId = c.body.client_id as string; await rm(file, { force: true }); await save({ clientId });
        d = await post('/oauth/device', { client_id: clientId, scope: SCOPES.join(' ') });
        if (!d.ok) throw new ApiError(400, 'UPSTREAM', 'Sign-in could not be started.');
      }
      const mine = (polling = Symbol()), until = Date.now() + d.body.expires_in * 1000;
      const poll = async () => {
        if (polling !== mine || Date.now() > until) return;
        const r = await post('/oauth/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId, device_code: d.body.device_code }).catch(() => null);
        if (r?.ok) { await locked(() => keep(clientId!, r.body)); console.error('Signed in to Galley.'); return; }
        if (!['access_denied', 'expired_token', 'invalid_grant'].includes(r?.body.error as string)) setTimeout(() => void poll(), d.body.interval * 1000).unref();
      };
      setTimeout(() => void poll(), d.body.interval * 1000).unref();
      return { url: d.body.verification_uri_complete, code: d.body.user_code, expiresInSeconds: d.body.expires_in };
    },
  };
}
