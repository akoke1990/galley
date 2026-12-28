import { createPrivateKey, createSign } from 'node:crypto';
import type { Client } from './http.js';

const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');
export interface ServiceAccount { email: string; key: string; keyId: string }
/** Takes three values from the key file. Its token_uri is ignored, so a doctored file cannot send the key's signature elsewhere. */
export function serviceAccount(json: string): ServiceAccount | null {
  try {
    const k = JSON.parse(json) as Record<string, unknown>;
    if (k.type !== 'service_account' || typeof k.client_email !== 'string' || typeof k.private_key !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(k.client_email)) return null;
    if (createPrivateKey(k.private_key).asymmetricKeyType !== 'rsa') return null;
    return { email: k.client_email, key: k.private_key, keyId: typeof k.private_key_id === 'string' ? k.private_key_id : '' };
  } catch { return null; }
}
export const NO_KEY = 'Paste the whole JSON key file of a Google service account.';

const WHY: Record<string, string> = {
  unauthorized_client: 'Google does not allow this service account to act for people yet. Check domain-wide delegation: the client ID and the scope must match, and changes can take up to 24 hours.',
  access_denied: 'The scope is not authorized for this service account in the Google Admin console.',
  invalid_client: 'Google does not accept this service account key.', disabled_client: 'This service account, or its key, is switched off in Google Cloud.', admin_policy_enforced: 'A policy in Google Workspace blocks this scope.',
};
/** Signs in as `subject` through domain-wide delegation, for one scope only. */
export async function delegated(c: Client, account: ServiceAccount, subject: string, scope: string, unknown: string): Promise<{ value: string; seconds: number }> {
  const now = Math.floor(Date.now() / 1000), head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(account.keyId ? { kid: account.keyId } : {}) })), body = b64(JSON.stringify({ iss: account.email, sub: subject, scope, aud: c.auth('/token'), iat: now, exp: now + 3600 }));
  const r = await c.request({ method: 'POST', url: c.auth('/token'), form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${b64(createSign('RSA-SHA256').update(`${head}.${body}`).sign(account.key))}` } }), code = String(r.json?.error ?? '');
  if (r.status !== 200 || typeof r.json?.access_token !== 'string') throw c.error(r.status, code || 'AUTH', code === 'invalid_grant' ? unknown : WHY[code] ?? `Google sign-in failed (HTTP ${r.status}).`);
  return { value: r.json.access_token as string, seconds: Number(r.json.expires_in) || 3600 };
}
