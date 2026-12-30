import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const newToken = (prefix: string) => `${prefix}_${randomBytes(32).toString('base64url')}`;
/** Some tokens travel in web addresses, and an address in a log would let its reader in. deploy/Caddyfile hides the same ones. */
export const hideTokens = (text: string) => text.replace(/[a-z]{3}_[\w-]{20,}/g, '[hidden]').replace(/(\/oauth\/device\/)[^/?]+/g, '$1[hidden]');
/** Tokens are stored only as hashes, so a database leak does not leak sessions. */
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
export async function hashPassword(p: string) { const s = randomBytes(16); return `${s.toString('hex')}:${(await scrypt(p, s, 64)).toString('hex')}`; }
const decoy = hashPassword(randomBytes(32).toString('hex'));
/** False when there is no password to match. The same work happens either way, so timing does not reveal who has an account. */
export async function checkPassword(p: string, stored: string | null | undefined) { const [s, h] = (stored ?? (await decoy)).split(':') as [string, string]; return timingSafeEqual(Buffer.from(h, 'hex'), await scrypt(p, Buffer.from(s, 'hex'), 64)) && !!stored; }
export function encrypt(plain: string, keyHex: string) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv), b = Buffer.concat([c.update(plain, 'utf8'), c.final()]); return [iv, c.getAuthTag(), b].map((x) => x.toString('base64')).join('.'); }
export function decrypt(blob: string, keyHex: string) { const [iv, tag, b] = blob.split('.').map((x) => Buffer.from(x, 'base64')) as [Buffer, Buffer, Buffer]; const d = createDecipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv); d.setAuthTag(tag); return Buffer.concat([d.update(b), d.final()]).toString('utf8'); }
export const pkce = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
