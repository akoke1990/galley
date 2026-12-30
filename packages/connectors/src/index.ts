import { aem } from './assets.js';
import { slack, teams } from './chat.js';
import { ajo, braze, eloqua, marketo, sfmc } from './email.js';
import { ConnectorError, ConnectorErrorOf } from './http.js';
import { entra, googledirectory, okta } from './directories.js';
import { gmail } from './gmail.js';
import { mailgun } from './mailgun.js';
import { klaviyo, postmark, resend } from './modern-esp.js';
import { bamboohr, rippling, workday } from './people.js';
import { eoa, litmus } from './render-vendors.js';
import { mailgunTestSend, postmarkTestSend, resendTestSend, smtpTestSend } from './test-send.js';
import type {
  AssetConnector, ChatConnector, CmsConnector, ConnectionConfig, EmailConnector,
  HrConnector, MailboxConnector, ProviderId, RenderVendorConnector, ReviewConnector,
  TestSendConnector, WorkConnector,
} from './types.js';
import { wordpress } from './wordpress.js';
import { asana, jira, linear, veeva, workfront } from './work.js';

export * from './types.js';
export { ConnectorError, clearTokenCache } from './http.js';
export { startSandbox, sandboxConfig } from './sandbox/server.js';
export { SANDBOX_PEOPLE, SANDBOX_SSO, sandboxGroupId } from './sandbox/idp.js';
export { SANDBOX_MAILGUN } from './sandbox/mailgun.js';
export { SANDBOX_WP } from './sandbox/wordpress.js';
export { PRACTICE_RESULTS, SANDBOX_ECOSYSTEM } from './sandbox/ecosystem.js';
export { INJECTED, SANDBOX_MCP } from './sandbox/mcp.js';
export { Outbound, OutboundError, isLoopback, isPublicIp, publicOnly } from './guard.js';
export * as mcp from './mcp/index.js';

export { BAMBOO_FIELDS, RIPPLING_FIELDS, WORKDAY_FIELDS, bamboohr, rippling, workday } from './people.js';
export { ENTRA_FIELDS, GOOGLE_DIRECTORY_SCOPE, GOOGLE_FIELDS, OKTA_FIELDS, okta } from './directories.js';
export { GMAIL_SCOPE, gmail } from './gmail.js';
export { KLAVIYO_REVISION, klaviyo, postmark, resend } from './modern-esp.js';
export { postmarkTestSend } from './test-send.js';
export { adfToText } from './work.js';
export { formatSlackBlocks, formatTeamsCard } from './chat.js';
export { describeMail, stampMimeMessage, stampMimeSignature, type MimeSignature, type StampMimeResult, type StampOptions } from './transport-relay.js';
export {
  createRelayServer, extractSenderEmail,
  type RelayServer, type RelayServerOptions, type RelaySignature, type RelayStats,
  type SignatureLookupContext, type SignatureResolver,
  type StampBatchRequest, type StampBatchResponse, type StampRequest,
} from './relay-server.js';
export { safeFetch, verifyConnection, verifyLlmConnection, type LlmVerifyInput, type LlmVerifyResult, type SafeFetchResult } from './verify.js';
export { SANDBOX_ENTRA, SANDBOX_OKTA, SANDBOX_RIPPLING, SANDBOX_WORKDAY } from './sandbox/directories.js';
export { SANDBOX_STAFF } from './sandbox/signatures.js';

export interface FieldMeta { name: string; label: string; required?: boolean; secret?: boolean; /** Several lines, such as a key file. */ long?: boolean; /** On or off. */ toggle?: boolean; hint?: string; options?: { value: string; label: string }[] }
/** `results` is set when the platform counts people for each message. It says which ID the platform needs. */
export interface ProviderMeta { results?: { id: string; hint?: string }; id: ProviderId; label: string; kind: 'email' | 'test_send' | 'work' | 'review' | 'assets' | 'people' | 'mailbox' | 'cms' | 'chat' | 'render'; needsAuthUrl: boolean; /** Set when the vendor has a few fixed addresses. */ addresses?: { value: string; label: string }[]; credentials: FieldMeta[]; settings: FieldMeta[] }
const f = (name: string, label: string, o: Omit<FieldMeta, 'name' | 'label'> = {}): FieldMeta => ({ name, label, ...o });
const client = [f('clientId', 'Client ID', { required: true }), f('clientSecret', 'Client secret', { required: true, secret: true })];
const mobile = f('mobile', 'Also read mobile numbers', { toggle: true, hint: 'These are often private. Leave this off unless people expect them in a signature.' });
export const PROVIDERS: Record<ProviderId, ProviderMeta> = {
  sfmc: { id: 'sfmc', label: 'Salesforce Marketing Cloud', kind: 'email', needsAuthUrl: true, credentials: client, settings: [f('accountId', 'Business unit ID'), f('categoryId', 'Content Builder folder ID')] },
  marketo: { id: 'marketo', label: 'Adobe Marketo Engage', kind: 'email', needsAuthUrl: true, credentials: client, settings: [f('folderId', 'Program or folder ID', { required: true }), f('folderType', 'Program or Folder'), f('templateFolderId', 'Template folder ID', { required: true }), f('fromName', 'From name', { required: true }), f('fromEmail', 'From address', { required: true }), f('replyEmail', 'Reply address')] },
  braze: { results: { id: 'Campaign ID', hint: 'For one version inside a campaign, add a colon and the ID of the variation.' }, id: 'braze', label: 'Braze', kind: 'email', needsAuthUrl: false, credentials: [f('apiKey', 'REST API key', { required: true, secret: true })], settings: [f('tags', 'Existing tags')] },
  ajo: { id: 'ajo', label: 'Adobe Journey Optimizer', kind: 'email', needsAuthUrl: true, credentials: client, settings: [f('orgId', 'IMS organization ID', { required: true }), f('sandboxName', 'Sandbox name', { required: true }), f('scope', 'OAuth scopes')] },
  eloqua: { id: 'eloqua', label: 'Oracle Eloqua', kind: 'email', needsAuthUrl: true, credentials: [...client, f('site', 'Company name', { required: true }), f('username', 'User name', { required: true }), f('password', 'Password', { required: true, secret: true })], settings: [f('emailGroupId', 'Email group ID', { required: true }), f('emailHeaderId', 'Header ID'), f('emailFooterId', 'Footer ID'), f('encodingId', 'Encoding ID'), f('folderId', 'Folder ID'), f('dynamicContentIds', 'Dynamic content IDs by name'), f('fieldMergeIds', 'Field merge IDs by name')] },
  klaviyo: { results: { id: 'Campaign ID' }, id: 'klaviyo', label: 'Klaviyo', kind: 'email', needsAuthUrl: false, addresses: [{ value: 'https://a.klaviyo.com', label: 'Global' }], credentials: [f('apiKey', 'Private API key', { required: true, secret: true })], settings: [] },
  resend: { results: { id: 'Broadcast ID' }, id: 'resend', label: 'Resend', kind: 'email', needsAuthUrl: false, addresses: [{ value: 'https://api.resend.com', label: 'Global' }], credentials: [f('apiKey', 'API key', { required: true, secret: true })], settings: [f('from', 'From address', { required: true, hint: 'Used for drafts and test sends, e.g. Acme <news@acme.example>' }), f('segmentId', 'Segment ID'), f('replyTo', 'Reply-To address')] },
  postmark: { id: 'postmark', label: 'Postmark', kind: 'email', needsAuthUrl: false, addresses: [{ value: 'https://api.postmarkapp.com', label: 'Global' }], credentials: [f('serverToken', 'Server API token', { required: true, secret: true })], settings: [f('from', 'From address', { hint: 'Used for test sends, e.g. Acme <news@acme.example>' }), f('replyTo', 'Reply-To address'), f('messageStream', 'Message stream', { hint: 'Optional Postmark message stream ID, e.g. outbound or broadcast.' })] },
  smtp: { id: 'smtp', label: 'SMTP Relay', kind: 'test_send', needsAuthUrl: false, credentials: [f('apiKey', 'Relay API key', { secret: true }), f('username', 'SMTP username'), f('password', 'SMTP password', { secret: true })], settings: [f('from', 'Default From address', { required: true }), f('replyTo', 'Reply-To address')] },
  veeva: { id: 'veeva', label: 'Veeva Vault PromoMats', kind: 'review', needsAuthUrl: false, credentials: [f('username', 'User name', { required: true }), f('password', 'Password', { required: true, secret: true })], settings: [f('vaultId', 'Vault ID', { required: true }), f('documentType', 'Document type'), f('lifecycle', 'Lifecycle'), f('approvedStates', 'States that count as approved')] },
  workfront: { id: 'workfront', label: 'Adobe Workfront', kind: 'work', needsAuthUrl: true, credentials: client, settings: [f('apiVersion', 'API version'), f('scope', 'OAuth scopes')] },
  asana: { id: 'asana', label: 'Asana', kind: 'work', needsAuthUrl: false, credentials: [f('accessToken', 'Access token', { required: true, secret: true })], settings: [] },
  jira: { id: 'jira', label: 'Jira', kind: 'work', needsAuthUrl: false, credentials: [f('email', 'Account email (for Basic auth)'), f('apiToken', 'API token or Bearer token', { required: true, secret: true })], settings: [] },
  linear: { id: 'linear', label: 'Linear', kind: 'work', needsAuthUrl: false, addresses: [{ value: 'https://api.linear.app', label: 'Global' }], credentials: [f('apiKey', 'API key or OAuth token', { required: true, secret: true })], settings: [] },
  aem: { id: 'aem', label: 'Adobe Experience Manager Assets', kind: 'assets', needsAuthUrl: false, credentials: [f('accessToken', 'Access token', { required: true, secret: true })], settings: [f('rootFolder', 'Only show this folder')] },
  bamboohr: { id: 'bamboohr', label: 'BambooHR', kind: 'people', needsAuthUrl: false, credentials: [f('apiKey', 'API key', { required: true, secret: true })], settings: [mobile] },
  googledirectory: { id: 'googledirectory', label: 'Google Workspace directory', kind: 'people', needsAuthUrl: true, credentials: [f('serviceAccountKey', 'Service account key file (JSON)', { required: true, secret: true, long: true })], settings: [f('adminEmail', 'Administrator to act as', { required: true, hint: 'The address of someone in your Google Workspace who may read users.' }), mobile] },
  entra: { id: 'entra', label: 'Microsoft Entra ID', kind: 'people', needsAuthUrl: true, credentials: client, settings: [f('directoryId', 'Directory (tenant) ID', { required: true }), mobile] },
  workday: { id: 'workday', label: 'Workday', kind: 'people', needsAuthUrl: false, credentials: [f('accessToken', 'Bearer access token', { required: true, secret: true })], settings: [f('tenant', 'Tenant name', { required: true, hint: 'Workday tenant slug used in /ccx/api/v1/{tenant}/workers.' }), mobile] },
  rippling: { id: 'rippling', label: 'Rippling', kind: 'people', needsAuthUrl: false, addresses: [{ value: 'https://api.rippling.com', label: 'Global' }], credentials: [f('apiToken', 'API token', { required: true, secret: true })], settings: [mobile] },
  okta: { id: 'okta', label: 'Okta Directory', kind: 'people', needsAuthUrl: false, credentials: [f('apiToken', 'API token (SSWS)', { required: true, secret: true })], settings: [mobile] },
  gmail: { id: 'gmail', label: 'Gmail signatures', kind: 'mailbox', needsAuthUrl: true, credentials: [f('serviceAccountKey', 'Service account key file (JSON)', { required: true, secret: true, long: true })], settings: [] },
  mailgun: { results: { id: 'Tag', hint: 'Give each version its own tag when you send it.' }, id: 'mailgun', label: 'Mailgun', kind: 'email', needsAuthUrl: false, addresses: [{ value: 'https://api.mailgun.net', label: 'United States' }, { value: 'https://api.eu.mailgun.net', label: 'European Union' }], credentials: [f('apiKey', 'API key', { required: true, secret: true })], settings: [f('domain', 'Sending domain', { required: true }), f('from', 'From address', { hint: 'Saved with the template. For example: Acme <news@acme.example>' }), f('replyTo', 'Reply address'), f('values', 'Where personal details are passed', { options: [{ value: 'recipient', label: 'For each person (recipient-variables)' }, { value: 'shared', label: 'Once for the message (t:variables)' }] })] },
  wordpress: { id: 'wordpress', label: 'WordPress', kind: 'cms', needsAuthUrl: false, credentials: [f('username', 'User name', { required: true }), f('applicationPassword', 'Application password', { required: true, secret: true, hint: 'Made in WordPress under Users > Profile. It is not the password you sign in with.' })], settings: [f('template', 'Page template', { hint: 'The file name your theme uses, for example page-no-title' })] },
  slack: { id: 'slack', label: 'Slack', kind: 'chat', needsAuthUrl: false, credentials: [f('botToken', 'Bot token (leave blank for Incoming Webhook)', { secret: true })], settings: [f('channel', 'Channel ID (required for Bot token)')] },
  teams: { id: 'teams', label: 'Microsoft Teams', kind: 'chat', needsAuthUrl: false, credentials: [f('accessToken', 'Bearer token (optional)', { secret: true })], settings: [] },
  litmus: { id: 'litmus', label: 'Litmus', kind: 'render', needsAuthUrl: false, addresses: [{ value: 'https://instant-api.litmus.com', label: 'Global' }], credentials: [f('apiKey', 'API key', { required: true, secret: true }), f('password', 'Password (optional)', { secret: true })], settings: [f('clients', 'Default client IDs')] },
  eoa: { id: 'eoa', label: 'Email on Acid', kind: 'render', needsAuthUrl: false, addresses: [{ value: 'https://api.emailonacid.com', label: 'Global' }], credentials: [f('apiKey', 'API key', { required: true, secret: true }), f('password', 'Account password', { required: true, secret: true })], settings: [f('clients', 'Default client IDs')] },
};

function pick<T>(cfg: ConnectionConfig, kind: ProviderMeta['kind'], table: Partial<Record<ProviderId, (c: ConnectionConfig) => T>>): T {
  const make = table[cfg.provider], meta = PROVIDERS[cfg.provider];
  if (!make) throw new ConnectorError(cfg.provider, 0, 'CONFIG', `${meta?.label ?? cfg.provider} cannot be used as the ${kind} connection.`);
  const absent = [...meta.credentials.filter((x) => x.required && !cfg.credentials[x.name]), ...meta.settings.filter((x) => x.required && !cfg.settings[x.name])].map((x) => x.label);
  if (meta.needsAuthUrl && !cfg.authUrl) absent.push('Sign-in address');
  if (absent.length) throw new ConnectorError(cfg.provider, 0, 'CONFIG', `${meta.label} is missing: ${absent.join(', ')}.`);
  return make(cfg);
}
/** Without the ID a platform gave what it saved, nobody can check or update it, and the next deploy would add a second copy. So that isn't a deploy that worked. */
function named<T extends EmailConnector | CmsConnector>(c: T, cfg: ConnectionConfig): T {
  const deploy = c.deploy.bind(c) as (a: never) => Promise<{ externalId: string }>;
  return { ...c, deploy: async (a: never) => { const r = await deploy(a); if (!r.externalId || /^(?:undefined|null|NaN)$/.test(r.externalId)) throw ConnectorErrorOf(cfg.provider, 'NO_ID', 'The platform accepted this but did not say what it saved it as. Look there before you try again, or you may get two.'); return r; } };
}
export const emailConnector = (cfg: ConnectionConfig): EmailConnector => named(pick(cfg, 'email', { sfmc, marketo, braze, ajo, eloqua, mailgun, klaviyo, resend, postmark }), cfg);
export const testSendConnector = (cfg: ConnectionConfig): TestSendConnector => pick(cfg, 'test_send', { resend: resendTestSend, mailgun: mailgunTestSend, postmark: postmarkTestSend, smtp: smtpTestSend });
export const workConnector = (cfg: ConnectionConfig): WorkConnector => pick(cfg, 'work', { workfront, asana, jira, linear });
export const reviewConnector = (cfg: ConnectionConfig): ReviewConnector => pick(cfg, 'review', { veeva });
export const assetConnector = (cfg: ConnectionConfig): AssetConnector => pick(cfg, 'assets', { aem });
export const hrConnector = (cfg: ConnectionConfig): HrConnector => pick(cfg, 'people', { bamboohr, googledirectory, entra, workday, rippling, okta });
export const mailboxConnector = (cfg: ConnectionConfig): MailboxConnector => pick(cfg, 'mailbox', { gmail });
export const cmsConnector = (cfg: ConnectionConfig): CmsConnector => named(pick(cfg, 'cms', { wordpress }), cfg);
export const chatConnector = (cfg: ConnectionConfig): ChatConnector => pick(cfg, 'chat', { slack, teams });
export const renderVendorConnector = (cfg: ConnectionConfig): RenderVendorConnector => pick(cfg, 'render', { litmus, eoa });
