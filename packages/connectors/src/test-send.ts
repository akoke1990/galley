import { Client, bearer, seg } from './http.js';
import { postmark, resend } from './modern-esp.js';
import type { ConnectionConfig, TestSendConnector, TestSendInput, TestSendResult } from './types.js';

const s = (cfg: ConnectionConfig, k: string) => (cfg.settings[k] === undefined || cfg.settings[k] === '' ? undefined : String(cfg.settings[k]));
const cleanRecipients = (c: Client, list: string[], label: string): string[] => {
  const to = list.map((x) => x.trim()).filter(Boolean);
  if (!to.length) throw c.error(0, 'VALIDATION', `${label} test send requires at least one recipient.`);
  return to;
};

/** Resend test-send adapter (POST /emails). */
export function resendTestSend(cfg: ConnectionConfig): TestSendConnector {
  const r = resend(cfg);
  return { provider: 'resend', sendTest: (input) => r.sendTest(input) };
}

/** Postmark test-send adapter (POST /email). */
export function postmarkTestSend(cfg: ConnectionConfig): TestSendConnector {
  const p = postmark(cfg);
  return { provider: 'postmark', sendTest: (input) => p.sendTest(input) };
}

/** Mailgun test-send adapter (POST /v3/{domain}/messages). Kept separate from template deploy so deploys never send. */
export function mailgunTestSend(cfg: ConnectionConfig): TestSendConnector {
  const domain = String(cfg.settings.domain ?? '').trim();
  return {
    provider: 'mailgun',
    async sendTest(input: TestSendInput): Promise<TestSendResult> {
      const c = new Client(cfg), to = cleanRecipients(c, input.to, 'Mailgun');
      if (!domain) throw c.error(0, 'CONFIG', 'Mailgun test send requires a sending domain.');
      const from = input.from ?? s(cfg, 'from');
      if (!from) throw c.error(0, 'CONFIG', 'Mailgun test send requires a From address.');
      const f = new FormData();
      f.set('from', from);
      f.set('to', to.join(', '));
      f.set('subject', input.subject);
      f.set('html', input.html);
      if (input.text !== undefined) f.set('text', input.text);
      const replyTo = input.replyTo ?? s(cfg, 'replyTo');
      if (replyTo) f.set('h:Reply-To', replyTo);
      const x = await c.request({
        method: 'POST',
        url: c.base(`/v3/${seg(domain)}/messages`),
        headers: { Authorization: `Basic ${Buffer.from(`api:${cfg.credentials.apiKey ?? ''}`).toString('base64')}` },
        multipart: f,
      });
      if (x.status === 401 || x.status === 403) throw c.error(x.status, 'AUTH', 'Mailgun sign-in failed. Check the API key and region.');
      if (x.status < 200 || x.status > 299) throw c.error(x.status, undefined, `Mailgun: ${x.json?.message ?? `HTTP ${x.status}`}`);
      return { messageId: String(x.json?.id ?? ''), accepted: to, provider: 'mailgun' };
    },
  };
}

/** HTTP-relay / sandbox SMTP test-send adapter (POST /send). Supports Bearer API key or HTTP Basic auth. */
export function smtpTestSend(cfg: ConnectionConfig): TestSendConnector {
  const path = s(cfg, 'path') ?? '/send';
  const authHeaders = (): Record<string, string> => {
    if (cfg.credentials.apiKey) return bearer(cfg.credentials.apiKey);
    if (cfg.credentials.username) return { Authorization: `Basic ${Buffer.from(`${cfg.credentials.username}:${cfg.credentials.password ?? ''}`).toString('base64')}` };
    return {};
  };
  return {
    provider: 'smtp',
    async sendTest(input: TestSendInput): Promise<TestSendResult> {
      const c = new Client(cfg), to = cleanRecipients(c, input.to, 'SMTP');
      const from = input.from ?? s(cfg, 'from');
      if (!from) throw c.error(0, 'CONFIG', 'SMTP test send requires a From address.');
      const replyTo = input.replyTo ?? s(cfg, 'replyTo');
      const x = await c.request({
        method: 'POST',
        url: c.base(path.startsWith('/') ? path : `/${path}`),
        headers: authHeaders(),
        json: { from, to, subject: input.subject, html: input.html, ...(input.text !== undefined ? { text: input.text } : {}), ...(replyTo ? { replyTo } : {}) },
      });
      if (x.status === 401 || x.status === 403) throw c.error(x.status, 'AUTH', `SMTP relay sign-in failed: ${x.json?.message ?? `HTTP ${x.status}`}`);
      if (x.status < 200 || x.status > 299) throw c.error(x.status, undefined, `SMTP relay: ${x.json?.message ?? `HTTP ${x.status}`}`);
      const accepted = Array.isArray(x.json?.accepted) ? x.json.accepted.map(String) : to;
      return { messageId: String(x.json?.messageId ?? x.json?.id ?? ''), accepted, provider: 'smtp' };
    },
  };
}
