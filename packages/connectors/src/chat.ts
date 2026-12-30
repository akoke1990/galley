import { Client, bearer } from './http.js';
import type { ChatConnector, ChatNotificationInput, ChatNotificationKind, ConnectionConfig } from './types.js';

const KIND_LABEL: Record<ChatNotificationKind, string> = {
  review_requested: 'Review requested',
  review_approved: 'Review approved',
  changes_requested: 'Changes requested',
  comment_mention: 'Mentioned in comment',
  signature_drift: 'Signature drift detected',
  rollout_complete: 'Signature rollout complete',
};

const TEAMS_COLOR: Record<ChatNotificationKind, string> = {
  review_requested: 'Accent',
  review_approved: 'Good',
  changes_requested: 'Warning',
  comment_mention: 'Accent',
  signature_drift: 'Attention',
  rollout_complete: 'Good',
};

const safeLink = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch { return undefined; }
};

const resolveActions = (input: ChatNotificationInput): { label: string; url: string }[] => {
  const out: { label: string; url: string }[] = [];
  for (const a of input.actions ?? []) {
    const url = safeLink(a.url);
    if (url && a.label.trim()) out.push({ label: a.label.trim().slice(0, 75), url });
  }
  const main = safeLink(input.url);
  if (main && !out.some((a) => a.url === main)) out.unshift({ label: 'Open in Galley', url: main });
  return out.slice(0, 5);
};

/** Formats a Galley notification as a Slack Block Kit payload (header, context, section + fields, action buttons). */
export function formatSlackBlocks(input: ChatNotificationInput): { text: string; blocks: Record<string, unknown>[] } {
  const label = KIND_LABEL[input.kind], actions = resolveActions(input);
  const blocks: Record<string, unknown>[] = [
    { type: 'header', text: { type: 'plain_text', text: input.title.slice(0, 150), emoji: true } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: `*Galley* · ${label}` }] },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: input.summary },
      ...(input.fields?.length ? { fields: input.fields.slice(0, 10).map((f) => ({ type: 'mrkdwn', text: `*${f.label}*\n${f.value}` })) } : {}),
    },
  ];
  if (actions.length) {
    blocks.push({
      type: 'actions',
      elements: actions.map((a, i) => ({
        type: 'button',
        text: { type: 'plain_text', text: a.label, emoji: true },
        url: a.url,
        ...(i === 0 ? { style: 'primary' } : {}),
      })),
    });
  }
  return { text: `[${label}] ${input.title}: ${input.summary}`, blocks };
}

/** Formats a Galley notification as a Microsoft Teams Adaptive Card 1.4 webhook payload with FactSet and OpenUrl ActionSet. */
export function formatTeamsCard(input: ChatNotificationInput): Record<string, unknown> {
  const label = KIND_LABEL[input.kind], actions = resolveActions(input);
  const body: Record<string, unknown>[] = [
    { type: 'TextBlock', text: `Galley · ${label}`, weight: 'Bolder', size: 'Small', color: TEAMS_COLOR[input.kind], wrap: true },
    { type: 'TextBlock', text: input.title, weight: 'Bolder', size: 'Large', wrap: true },
    { type: 'TextBlock', text: input.summary, wrap: true },
  ];
  if (input.fields?.length) {
    body.push({ type: 'FactSet', facts: input.fields.map((f) => ({ title: f.label, value: f.value })) });
  }
  if (actions.length) {
    body.push({
      type: 'ActionSet',
      actions: actions.map((a) => ({ type: 'Action.OpenUrl', title: a.label, url: a.url })),
    });
  }
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body,
        },
      },
    ],
  };
}

/** A webhook address works like a password, so an answer that repeats it, or the part after the host, is redacted like one. */
function client(cfg: ConnectionConfig): Client {
  const at = URL.canParse(cfg.baseUrl) ? new URL(cfg.baseUrl) : undefined;
  return new Client({ ...cfg, credentials: { ...cfg.credentials, address: cfg.baseUrl, ...(at ? { path: `${at.pathname}${at.search}` } : {}) } });
}

/** Slack Incoming Webhook or Web API (chat.postMessage) notification connector. */
export function slack(cfg: ConnectionConfig): ChatConnector {
  const botToken = cfg.credentials.botToken ?? '', channel = cfg.settings.channel ? String(cfg.settings.channel).trim() : '';
  if (botToken && !channel) throw new Client(cfg).error(0, 'CONFIG', 'Slack bot token mode requires a channel ID.');
  return {
    provider: 'slack',
    async notify(input) {
      const c = client(cfg), payload = formatSlackBlocks(input);
      const url = botToken ? (cfg.baseUrl.endsWith('/chat.postMessage') ? cfg.baseUrl : c.base('/api/chat.postMessage')) : cfg.baseUrl;
      const json = botToken ? { channel, ...payload } : payload;
      const r = await c.request({ method: 'POST', url, ...(botToken ? { headers: bearer(botToken) } : {}), json });
      if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', `Slack sign-in failed (HTTP ${r.status}).`);
      if (r.status < 200 || r.status > 299) throw c.error(r.status, r.json?.error, `Slack: ${r.json?.error ?? (r.text.trim() || `HTTP ${r.status}`)}`);
      if (r.json && r.json.ok === false) throw c.error(r.status, String(r.json.error ?? 'SLACK_ERROR'), `Slack: ${r.json.error ?? 'rejected message'}`);
      return { ok: true, status: r.status };
    },
  };
}

/** Microsoft Teams Incoming Webhook notification connector (Adaptive Card 1.4). */
export function teams(cfg: ConnectionConfig): ChatConnector {
  const token = cfg.credentials.accessToken ?? '';
  return {
    provider: 'teams',
    async notify(input) {
      const c = client(cfg), json = formatTeamsCard(input);
      const r = await c.request({ method: 'POST', url: cfg.baseUrl, ...(token ? { headers: bearer(token) } : {}), json });
      if (r.status === 401 || r.status === 403) throw c.error(r.status, 'AUTH', `Microsoft Teams rejected credentials (HTTP ${r.status}).`);
      if (r.status < 200 || r.status > 299) throw c.error(r.status, undefined, `Microsoft Teams: ${r.json?.error?.message ?? r.json?.message ?? (r.text.trim() || `HTTP ${r.status}`)}`);
      return { ok: true, status: r.status };
    },
  };
}
