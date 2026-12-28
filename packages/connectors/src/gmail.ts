import { createPrivateKey, createSign } from 'node:crypto';
import { Client, ConnectorErrorOf, bearer, seg, withToken, type Res } from './http.js';
import type { ConnectionConfig, MailboxConnector } from './types.js';

/** The narrowest scope Google documents for reading and changing a signature on the main address. It cannot read or send mail. */
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.settings.basic';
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

const WHY: Record<string, string> = {
  unauthorized_client: 'Google does not allow this service account to act for people yet. Check domain-wide delegation: the client ID and the scope must match, and changes can take up to 24 hours.',
  access_denied: 'The scope is not authorized for this service account in the Google Admin console.',
  invalid_grant: 'Google does not know this mailbox, or the service account key is no longer valid.',
  invalid_client: 'Google does not accept this service account key.', disabled_client: 'This service account, or its key, is switched off in Google Cloud.', admin_policy_enforced: 'A policy in Google Workspace blocks this scope.',
};

/** Gmail signatures through users.settings.sendAs, one mailbox at a time, acting as its owner. */
export function gmail(cfg: ConnectionConfig): MailboxConnector {
  const account = serviceAccount(cfg.credentials.serviceAccountKey ?? '');
  if (!account) throw ConnectorErrorOf('gmail', 'CONFIG', 'Paste the whole JSON key file of a Google service account.');
  const as = (email: string) => {
    // The person is part of the credentials, so tokens are cached per person and one person's token can never open another's mailbox.
    const c = new Client({ ...cfg, credentials: { ...cfg.credentials, privateKey: account.key, subject: email } });
    const token = async () => {
      const now = Math.floor(Date.now() / 1000), head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(account.keyId ? { kid: account.keyId } : {}) })), body = b64(JSON.stringify({ iss: account.email, sub: email, scope: GMAIL_SCOPE, aud: c.auth('/token'), iat: now, exp: now + 3600 }));
      const r = await c.request({ method: 'POST', url: c.auth('/token'), form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${b64(createSign('RSA-SHA256').update(`${head}.${body}`).sign(account.key))}` } }), code = String(r.json?.error ?? '');
      if (r.status !== 200 || typeof r.json?.access_token !== 'string') throw c.error(r.status, code || 'AUTH', WHY[code] ?? `Google sign-in failed (HTTP ${r.status}).`);
      return { value: r.json.access_token as string, seconds: Number(r.json.expires_in) || 3600 };
    };
    const call = async (method: string, path: string, json?: unknown): Promise<Res> => {
      const r = await withToken(c, token, (t) => c.request({ method, url: c.base(`/gmail/v1/users/me/settings/sendAs${path}`), headers: bearer(t), ...(json === undefined ? {} : { json }) }));
      if (r.status !== 200) {
        const reason = String(r.json?.error?.errors?.[0]?.reason ?? r.json?.error?.status ?? '');
        throw c.error(r.status, reason || undefined, r.status === 429 || /ratelimit/i.test(reason) ? 'Gmail asked Galley to slow down. Try this person again in a few minutes.' : r.status === 403 ? 'Gmail refused to change this mailbox’s settings.' : r.status >= 500 ? 'Gmail had a problem. Try this person again.' : `Gmail did not accept the request (HTTP ${r.status}).`);
      }
      return r;
    };
    return { c, call };
  };
  const main = async (x: ReturnType<typeof as>) => {
    const r = await x.call('GET', ''), list = r.json?.sendAs, one = Array.isArray(list) ? (list as { isPrimary?: boolean; sendAsEmail?: string; signature?: string }[]).find((s) => s.isPrimary) : undefined;
    if (!one || typeof one.sendAsEmail !== 'string') throw x.c.error(200, undefined, 'Gmail did not name a main address for this mailbox.');
    return { address: one.sendAsEmail, html: typeof one.signature === 'string' ? one.signature : '' };
  };
  return {
    provider: 'gmail',
    maxChars: 10_000,
    read: (email) => main(as(email)),
    async write(email, html) {
      const x = as(email), { address } = await main(x);
      await x.call('PATCH', `/${seg(address)}`, { signature: html });
      // Gmail cleans what it stores, so the caller is told what is really there now rather than what was sent.
      const now = await x.call('GET', `/${seg(address)}`);
      return { address, html: typeof now.json?.signature === 'string' ? now.json.signature : '' };
    },
  };
}
