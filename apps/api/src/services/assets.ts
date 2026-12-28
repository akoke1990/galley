import { lookup } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { and, desc, eq, ilike, or, isNull, sql } from 'drizzle-orm';
import { imageSize } from 'image-size';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import type { Deps } from '../deps.js';
import { t, type Tx } from '../db/index.js';
import { hashToken, newToken } from '../crypto.js';
import { audit } from './audit.js';
import { loadEmail } from './documents.js';

export const MAX_IMAGE = 3.5 * 1024 * 1024;
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif' };
export type AssetRow = typeof t.assets.$inferSelect;

/** Blocks loopback, private, link-local, multicast and reserved ranges, including IPv4 mapped into IPv6. */
export function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 6) { const v = ip.toLowerCase(), m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v); return m ? isPublicIp(m[1]!) : /^[23]/.test(v) && !v.startsWith('2001:db8') && !v.startsWith('2002:'); }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19)));
}
/** For addresses an admin saves. Requires https and a public address. */
export async function assertPublicUrl(url: string): Promise<void> {
  const u = new URL(url), found = isIP(u.hostname.replace(/^\[|\]$/g, '')) ? [{ address: u.hostname.replace(/^\[|\]$/g, '') }] : await lookup(u.hostname, { all: true }).catch(() => []);
  if (u.protocol !== 'https:' || u.username || !found.length || !found.every((f) => isPublicIp(f.address))) throw new GalleyError('VALIDATION', 'Use the platform’s public https address.');
}
/** `fetch` for a public https address. The checked address is the one connected to, and redirects are returned rather than followed. */
export async function fetchPublicUrl(url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}): Promise<Response> {
  await assertPublicUrl(url);
  const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, ''), found = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (!found.length || !found.every((f) => isPublicIp(f.address))) throw new GalleyError('VALIDATION', 'Use the platform’s public https address.');
  const { address, family } = found[0]!;
  return new Promise((ok, fail) => {
    const q = httpsRequest(u, { method: init.method ?? 'GET', headers: { ...init.headers, ...(init.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(init.body)) }) }, timeout: 10_000, ...(init.signal ? { signal: init.signal } : {}), lookup: (_h, o, cb) => ((o as { all?: boolean }).all ? (cb as unknown as (e: null, a: object[]) => void)(null, [{ address, family }]) : cb(null, address, family)) }, (r) => {
      const parts: Buffer[] = []; let n = 0;
      r.on('data', (c: Buffer) => { n += c.length; if (n > 1024 * 1024) r.destroy(new Error('The answer is too large.')); else parts.push(c); });
      r.on('error', fail);
      r.on('end', () => { const headers = new Headers(); for (const [k, v] of Object.entries(r.headers)) for (const x of [v].flat()) if (x !== undefined) headers.append(k, x); const status = r.statusCode ?? 502; ok(new Response([204, 304].includes(status) ? null : Buffer.concat(parts), { status, headers })); });
    });
    q.on('timeout', () => q.destroy(new Error('The address did not answer in time.'))); q.on('error', fail); q.end(init.body);
  });
}
/** Fetches a public image. The checked address is the one connected to, so DNS can't be swapped after the check. */
async function fetchPublic(url: string): Promise<Buffer> {
  let u: URL; try { u = new URL(url); } catch { throw new GalleyError('VALIDATION', 'That is not a valid URL.'); }
  if (u.protocol !== 'https:' || (u.port && u.port !== '443')) throw new GalleyError('VALIDATION', 'Image URLs must use https.');
  const found = await lookup(u.hostname, { all: true }).catch(() => []);
  if (!found.length || !found.every((f) => isPublicIp(f.address))) throw new GalleyError('VALIDATION', 'That address cannot be reached.');
  const { address, family } = found[0]!;
  return new Promise((ok, fail) => {
    const no = (m: string) => fail(new GalleyError('VALIDATION', m));
    const q = httpsRequest(u, { timeout: 15_000, lookup: (_h, o, cb) => ((o as { all?: boolean }).all ? (cb as unknown as (e: null, a: object[]) => void)(null, [{ address, family }]) : cb(null, address, family)) }, (r) => {
      if (r.statusCode !== 200) { r.destroy(); return no(`The image address returned ${r.statusCode}. Use a direct link.`); }
      const parts: Buffer[] = []; let n = 0;
      r.on('data', (c: Buffer) => { n += c.length; if (n > MAX_IMAGE) { r.destroy(); no('The image is over 3.5 MB.'); } else parts.push(c); });
      r.on('end', () => ok(Buffer.concat(parts))); r.on('error', () => no('The image could not be downloaded.'));
    });
    q.on('timeout', () => q.destroy()); q.on('error', () => no('The image could not be downloaded.')); q.end();
  });
}

function checkImage(body: Buffer) {
  if (body.length > MAX_IMAGE) throw new GalleyError('VALIDATION', 'The image is over 3.5 MB.');
  let size: ReturnType<typeof imageSize>; try { size = imageSize(body); } catch { throw new GalleyError('VALIDATION', 'Use a PNG, JPG or GIF image.'); }
  const mime = MIME[size.type ?? ''];
  if (!mime || !size.width || !size.height) throw new GalleyError('VALIDATION', 'Use a PNG, JPG or GIF image.');
  return { mime, width: size.width, height: size.height };
}

export class AssetService {
  constructor(private d: Deps) {}
  async store(actor: Actor, input: { body: Buffer; name: string; alt?: string; approved?: boolean; emailId?: string }): Promise<AssetRow> {
    const { mime, width, height } = checkImage(input.body);
    return this.d.db.transaction(async (tx) => {
      const [a] = await tx.insert(t.assets).values({ tenantId: actor.tenantId, name: input.name.slice(0, 200), objectKey: '', mime, width, height, bytes: input.body.length, alt: input.alt ?? '', approved: input.approved ?? false, emailId: input.emailId ?? null, createdBy: actor.userId }).returning();
      const objectKey = `assets/${actor.tenantId}/${a!.id}`;
      await this.d.storage.put(objectKey, input.body, mime);
      const [row] = await tx.update(t.assets).set({ objectKey }).where(eq(t.assets.id, a!.id)).returning();
      await audit(tx, actor, 'image.uploaded', { type: 'image', id: row!.id }, { name: row!.name, bytes: row!.bytes, emailId: input.emailId ?? null });
      return row!;
    });
  }
  /** For a picture whose owner is not a Galley user, so there is no permission to check here. Callers check instead. Kept out of the gallery by its owner tag. */
  async storeFor(tx: Tx, tenantId: string, owner: string, body: Buffer): Promise<AssetRow> {
    const { mime, width, height } = checkImage(body);
    if (width < 64 || height < 64 || Math.abs(width - height) / Math.max(width, height) > 0.02) throw new GalleyError('VALIDATION', 'Use a square picture of at least 64 by 64 pixels.');
    const id = randomUUID().replaceAll('-', ''), objectKey = `assets/${tenantId}/${id}`;
    await this.d.storage.put(objectKey, body, mime);
    return (await tx.insert(t.assets).values({ id, tenantId, name: 'Portrait', objectKey, mime, width, height, bytes: body.length, alt: '', approved: false, emailId: owner, createdBy: null }).returning())[0]!;
  }
  async upload(actor: Actor, input: { body: Buffer; name: string; alt?: string; emailId?: string; approve?: boolean }) {
    authorize(actor, 'image.upload', 'images:write');
    if (input.emailId) await loadEmail(this.d.db, actor, input.emailId);
    if (input.approve) authorize(actor, 'brand.manage');
    return this.store(actor, { ...input, approved: input.approve ?? false });
  }
  async uploadUrls(actor: Actor, emailId: string, urls: string[]) {
    authorize(actor, 'image.upload', 'images:write'); await loadEmail(this.d.db, actor, emailId);
    return Promise.all(urls.map(async (url) => this.store(actor, { body: await fetchPublic(url), name: decodeURIComponent(new URL(url).pathname.split('/').pop() || 'image'), emailId })));
  }
  async gallery(actor: Actor, q: { name?: string; page: number; pageSize: number; emailId?: string }) {
    authorize(actor, 'library.read', 'dam:read');
    const where = and(eq(t.assets.tenantId, actor.tenantId), q.emailId ? or(eq(t.assets.approved, true), eq(t.assets.emailId, q.emailId)) : or(eq(t.assets.approved, true), isNull(t.assets.emailId)), ...(q.name ? [ilike(t.assets.name, `%${q.name.replace(/[\\%_]/g, '\\$&')}%`)] : []));
    const [rows, [n]] = await Promise.all([this.d.db.select().from(t.assets).where(where).orderBy(desc(t.assets.createdAt)).limit(q.pageSize).offset((q.page - 1) * q.pageSize), this.d.db.select({ n: sql<number>`count(*)::int` }).from(t.assets).where(where)]);
    return { rows, total: n!.n };
  }
  async startSession(actor: Actor, emailId: string, labels: string[]) {
    authorize(actor, 'image.upload', 'images:write'); await loadEmail(this.d.db, actor, emailId);
    const token = newToken('upl'), expiresAt = new Date(Date.now() + 15 * 60_000);
    const [s] = await this.d.db.insert(t.uploadSessions).values({ tokenHash: hashToken(token), tenantId: actor.tenantId, emailId, userId: actor.userId, labels, expiresAt }).returning();
    return { id: s!.id, url: `${this.d.env.API_URL}/u/${token}`, expiresAt };
  }
  async sessionByToken(token: string) {
    const [s] = await this.d.db.select().from(t.uploadSessions).where(eq(t.uploadSessions.tokenHash, hashToken(token)));
    if (!s || s.usedAt || s.expiresAt < new Date()) throw new GalleyError('NOT_FOUND', 'This upload link was already used or has expired. Ask for a new one.');
    return s;
  }
  async finishSession(token: string, files: { body: Buffer; name: string }[]) {
    const s = await this.sessionByToken(token);
    if (!files.length || files.length > s.labels.length) throw new GalleyError('VALIDATION', `Choose between 1 and ${s.labels.length} images.`);
    for (const f of files) checkImage(f.body);
    // Files are known to be good. Claim before storing: two parallel posts can't both use a single-use link.
    const claimed = await this.d.db.update(t.uploadSessions).set({ usedAt: new Date() }).where(and(eq(t.uploadSessions.id, s.id), isNull(t.uploadSessions.usedAt))).returning();
    if (!claimed.length) throw new GalleyError('NOT_FOUND', 'This upload link was already used. Ask for a new one.');
    const [u] = await this.d.db.select().from(t.users).where(eq(t.users.id, s.userId));
    const actor: Actor = { tenantId: s.tenantId, userId: s.userId, name: u!.name, role: u!.role, libraryIds: u!.libraryIds, via: 'session', scopes: [] };
    const rows = []; for (const f of files) rows.push(await this.store(actor, { ...f, emailId: s.emailId }));
    await this.d.db.update(t.uploadSessions).set({ assetIds: rows.map((r) => r.id) }).where(eq(t.uploadSessions.id, s.id));
    return rows;
  }
  async checkSession(actor: Actor, id: string) {
    authorize(actor, 'image.upload', 'images:write');
    const [s] = await this.d.db.select().from(t.uploadSessions).where(and(eq(t.uploadSessions.id, id), eq(t.uploadSessions.userId, actor.userId)));
    if (!s) throw new GalleyError('NOT_FOUND', 'Upload not found.');
    const rows = s.assetIds.length ? await this.d.db.select().from(t.assets).where(eq(t.assets.emailId, s.emailId)) : [];
    return { done: s.assetIds.length > 0, expired: !s.usedAt && s.expiresAt < new Date(), images: s.assetIds.flatMap((x) => rows.find((r) => r.id === x) ?? []) };
  }
}
