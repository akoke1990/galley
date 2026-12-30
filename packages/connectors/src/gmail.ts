import { Client, ConnectorErrorOf, bearer, seg, withToken, type Res } from './http.js';
import { NO_KEY, delegated, serviceAccount } from './google.js';
import type { ConnectionConfig, GmailConnector, MailboxAlias } from './types.js';

/** The narrowest scope Google documents for reading and changing a signature on the main address. It cannot read or send mail. */
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.settings.basic';

interface SendAsEntry {
  isPrimary?: boolean;
  sendAsEmail?: string;
  signature?: string;
  verificationStatus?: string;
}

/** Gmail signatures through users.settings.sendAs, one mailbox at a time, acting as its owner. */
export function gmail(cfg: ConnectionConfig): GmailConnector {
  const account = serviceAccount(cfg.credentials.serviceAccountKey ?? '');
  if (!account) throw ConnectorErrorOf('gmail', 'CONFIG', NO_KEY);
  const as = (email: string) => {
    // The person is part of the credentials, so tokens are cached per person and one person's token can never open another's mailbox.
    const c = new Client({ ...cfg, credentials: { ...cfg.credentials, privateKey: account.key, subject: email } });
    const token = () => delegated(c, account, email, GMAIL_SCOPE, 'Google does not know this mailbox, or the service account key is no longer valid.');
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
    const r = await x.call('GET', ''), list = r.json?.sendAs, one = Array.isArray(list) ? (list as SendAsEntry[]).find((s) => s.isPrimary) : undefined;
    if (!one || typeof one.sendAsEmail !== 'string') throw x.c.error(200, undefined, 'Gmail did not name a main address for this mailbox.');
    return { address: one.sendAsEmail, html: typeof one.signature === 'string' ? one.signature : '' };
  };
  const writeOne = async (x: ReturnType<typeof as>, address: string, html: string) => {
    await x.call('PATCH', `/${seg(address)}`, { signature: html });
    // Gmail cleans what it stores, so the caller is told what is really there now rather than what was sent.
    const now = await x.call('GET', `/${seg(address)}`);
    return { address: typeof now.json?.sendAsEmail === 'string' ? now.json.sendAsEmail : address, html: typeof now.json?.signature === 'string' ? now.json.signature : '' };
  };
  return {
    provider: 'gmail',
    maxChars: 10_000,
    read: (email) => main(as(email)),
    async write(email, html) {
      const x = as(email), { address } = await main(x);
      return writeOne(x, address, html);
    },
    async listAliases(email): Promise<MailboxAlias[]> {
      const x = as(email), r = await x.call('GET', ''), list = r.json?.sendAs;
      if (!Array.isArray(list)) return [];
      return (list as SendAsEntry[])
        .filter((s): s is SendAsEntry & { sendAsEmail: string } => typeof s.sendAsEmail === 'string' && s.sendAsEmail.length > 0)
        .map((s) => ({
          address: s.sendAsEmail,
          isPrimary: s.isPrimary === true,
          verified: s.isPrimary === true || s.verificationStatus === 'accepted',
          html: typeof s.signature === 'string' ? s.signature : '',
        }));
    },
    async writeAlias(email, sendAsEmail, html) {
      const x = as(email), target = sendAsEmail.trim();
      if (!target) throw x.c.error(0, 'VALIDATION', 'A send-as alias address is required.');
      return writeOne(x, target, html);
    },
  };
}
