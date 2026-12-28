import { aem } from './assets.js';
import { ajo, braze, eloqua, marketo, sfmc } from './email.js';
import { ConnectorError } from './http.js';
import { mailgun } from './mailgun.js';
import type { AssetConnector, CmsConnector, ConnectionConfig, EmailConnector, ProviderId, ReviewConnector, WorkConnector } from './types.js';
import { wordpress } from './wordpress.js';
import { asana, veeva, workfront } from './work.js';

export * from './types.js';
export { ConnectorError, clearTokenCache } from './http.js';
export { startSandbox, sandboxConfig } from './sandbox/server.js';
export { SANDBOX_PEOPLE, SANDBOX_SSO } from './sandbox/idp.js';
export { SANDBOX_MAILGUN } from './sandbox/mailgun.js';
export { SANDBOX_WP } from './sandbox/wordpress.js';
export { INJECTED, SANDBOX_MCP } from './sandbox/mcp.js';
export { Outbound, OutboundError, isPublicIp } from './guard.js';
export * as mcp from './mcp/index.js';

export interface FieldMeta { name: string; label: string; required?: boolean; secret?: boolean; hint?: string; options?: { value: string; label: string }[] }
export interface ProviderMeta { id: ProviderId; label: string; kind: 'email' | 'work' | 'review' | 'assets' | 'cms'; needsAuthUrl: boolean; /** Set when the vendor has a few fixed addresses. */ addresses?: { value: string; label: string }[]; credentials: FieldMeta[]; settings: FieldMeta[] }
const f = (name: string, label: string, o: Omit<FieldMeta, 'name' | 'label'> = {}): FieldMeta => ({ name, label, ...o });
const client = [f('clientId', 'Client ID', { required: true }), f('clientSecret', 'Client secret', { required: true, secret: true })];
export const PROVIDERS: Record<ProviderId, ProviderMeta> = {
  sfmc: { id: 'sfmc', label: 'Salesforce Marketing Cloud', kind: 'email', needsAuthUrl: true, credentials: client, settings: [f('accountId', 'Business unit ID'), f('categoryId', 'Content Builder folder ID')] },
  marketo: { id: 'marketo', label: 'Adobe Marketo Engage', kind: 'email', needsAuthUrl: true, credentials: client, settings: [f('folderId', 'Program or folder ID', { required: true }), f('folderType', 'Program or Folder'), f('templateFolderId', 'Template folder ID', { required: true }), f('fromName', 'From name', { required: true }), f('fromEmail', 'From address', { required: true }), f('replyEmail', 'Reply address')] },
  braze: { id: 'braze', label: 'Braze', kind: 'email', needsAuthUrl: false, credentials: [f('apiKey', 'REST API key', { required: true, secret: true })], settings: [f('tags', 'Existing tags')] },
  ajo: { id: 'ajo', label: 'Adobe Journey Optimizer', kind: 'email', needsAuthUrl: true, credentials: client, settings: [f('orgId', 'IMS organization ID', { required: true }), f('sandboxName', 'Sandbox name', { required: true }), f('scope', 'OAuth scopes')] },
  eloqua: { id: 'eloqua', label: 'Oracle Eloqua', kind: 'email', needsAuthUrl: true, credentials: [...client, f('site', 'Company name', { required: true }), f('username', 'User name', { required: true }), f('password', 'Password', { required: true, secret: true })], settings: [f('emailGroupId', 'Email group ID', { required: true }), f('emailHeaderId', 'Header ID'), f('emailFooterId', 'Footer ID'), f('encodingId', 'Encoding ID'), f('folderId', 'Folder ID'), f('dynamicContentIds', 'Dynamic content IDs by name'), f('fieldMergeIds', 'Field merge IDs by name')] },
  veeva: { id: 'veeva', label: 'Veeva Vault PromoMats', kind: 'review', needsAuthUrl: false, credentials: [f('username', 'User name', { required: true }), f('password', 'Password', { required: true, secret: true })], settings: [f('vaultId', 'Vault ID', { required: true }), f('documentType', 'Document type'), f('lifecycle', 'Lifecycle'), f('approvedStates', 'States that count as approved')] },
  workfront: { id: 'workfront', label: 'Adobe Workfront', kind: 'work', needsAuthUrl: true, credentials: client, settings: [f('apiVersion', 'API version'), f('scope', 'OAuth scopes')] },
  asana: { id: 'asana', label: 'Asana', kind: 'work', needsAuthUrl: false, credentials: [f('accessToken', 'Access token', { required: true, secret: true })], settings: [] },
  aem: { id: 'aem', label: 'Adobe Experience Manager Assets', kind: 'assets', needsAuthUrl: false, credentials: [f('accessToken', 'Access token', { required: true, secret: true })], settings: [f('rootFolder', 'Only show this folder')] },
  mailgun: { id: 'mailgun', label: 'Mailgun', kind: 'email', needsAuthUrl: false, addresses: [{ value: 'https://api.mailgun.net', label: 'United States' }, { value: 'https://api.eu.mailgun.net', label: 'European Union' }], credentials: [f('apiKey', 'API key', { required: true, secret: true })], settings: [f('domain', 'Sending domain', { required: true }), f('from', 'From address', { hint: 'Saved with the template. For example: Acme <news@acme.example>' }), f('replyTo', 'Reply address'), f('values', 'Where personal details are passed', { options: [{ value: 'recipient', label: 'For each person (recipient-variables)' }, { value: 'shared', label: 'Once for the message (t:variables)' }] })] },
  wordpress: { id: 'wordpress', label: 'WordPress', kind: 'cms', needsAuthUrl: false, credentials: [f('username', 'User name', { required: true }), f('applicationPassword', 'Application password', { required: true, secret: true, hint: 'Made in WordPress under Users > Profile. It is not the password you sign in with.' })], settings: [f('template', 'Page template', { hint: 'The file name your theme uses, for example page-no-title' })] },
};

function pick<T>(cfg: ConnectionConfig, kind: ProviderMeta['kind'], table: Partial<Record<ProviderId, (c: ConnectionConfig) => T>>): T {
  const make = table[cfg.provider], meta = PROVIDERS[cfg.provider];
  if (!make) throw new ConnectorError(cfg.provider, 0, 'CONFIG', `${meta?.label ?? cfg.provider} cannot be used as the ${kind} connection.`);
  const absent = [...meta.credentials.filter((x) => x.required && !cfg.credentials[x.name]), ...meta.settings.filter((x) => x.required && !cfg.settings[x.name])].map((x) => x.label);
  if (meta.needsAuthUrl && !cfg.authUrl) absent.push('Sign-in address');
  if (absent.length) throw new ConnectorError(cfg.provider, 0, 'CONFIG', `${meta.label} is missing: ${absent.join(', ')}.`);
  return make(cfg);
}
export const emailConnector = (cfg: ConnectionConfig): EmailConnector => pick(cfg, 'email', { sfmc, marketo, braze, ajo, eloqua, mailgun });
export const workConnector = (cfg: ConnectionConfig): WorkConnector => pick(cfg, 'work', { workfront, asana });
export const reviewConnector = (cfg: ConnectionConfig): ReviewConnector => pick(cfg, 'review', { veeva });
export const assetConnector = (cfg: ConnectionConfig): AssetConnector => pick(cfg, 'assets', { aem });
export const cmsConnector = (cfg: ConnectionConfig): CmsConnector => pick(cfg, 'cms', { wordpress });
