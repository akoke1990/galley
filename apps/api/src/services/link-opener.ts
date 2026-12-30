import { lookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { eq } from 'drizzle-orm';
import { isLoopback, isPublicIp, publicOnly } from '@galley/connectors';
import type { OpenLink } from '@galley/governance';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { sandboxAllowed } from './sso.js';

const no = (code: string) => Object.assign(new Error(code), { code });

/**
 * Opens one address for the link check and reads the headers only. Every hop comes through here, and the address is checked while
 * connecting, so neither a DNS answer nor a redirect can lead inside the network.
 */
export const linkOpener = (d: Deps): OpenLink => async (raw, { method, signal }) => {
  const u = new URL(raw), own = `${d.env.API_URL.replace(/\/+$/, '')}/a/`;
  if (raw.startsWith(own)) {
    const [a] = await d.db.select({ key: t.assets.objectKey, mime: t.assets.mime }).from(t.assets).where(eq(t.assets.id, raw.slice(own.length).split(/[?#]/)[0]!));
    if (!a) return { status: 404 };
    try { await d.storage.get(a.key); } catch { throw no('UNREADABLE'); }
    return { status: 200, type: a.mime, stored: true };
  }
  const known = u.origin === new URL(d.env.SANDBOX_URL).origin ? sandboxAllowed(d.env) : !!d.net?.allow?.includes(u.origin), host = u.hostname.replace(/^\[|\]$/g, '');
  if (!known) {
    if (u.protocol !== 'https:' || u.username || u.password) throw no('NOT_HTTPS');
    // Node skips the lookup for a literal address, so that is checked here.
    if (isLoopback(u) || (isIP(host) && !isPublicIp(host))) throw no('BLOCKED');
  }
  return new Promise((ok, fail) => {
    const q = (u.protocol === 'https:' ? https : http).request(u, { method, signal, /* A shared connection would skip the address check. */ agent: false, headers: { 'user-agent': 'Galley link check', accept: '*/*' }, ...(known ? {} : { lookup: publicOnly(d.net?.lookup ?? lookup) }) }, (r) => { ok({ status: r.statusCode ?? 0, location: r.headers.location, type: r.headers['content-type'] }); r.destroy(); });
    q.on('error', fail); q.end();
  });
};
