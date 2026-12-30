import type { Package, WebPage } from '@galley/compiler';

export type ProviderId =
  | 'sfmc' | 'marketo' | 'braze' | 'ajo' | 'eloqua'
  | 'veeva' | 'workfront' | 'asana' | 'aem'
  | 'bamboohr' | 'googledirectory' | 'entra' | 'workday' | 'rippling' | 'okta' | 'gmail'
  | 'mailgun' | 'wordpress'
  | 'klaviyo' | 'resend' | 'postmark' | 'smtp'
  | 'jira' | 'linear'
  | 'slack' | 'teams'
  | 'litmus' | 'eoa';
export type EmailProviderId = Extract<ProviderId, 'sfmc' | 'marketo' | 'braze' | 'ajo' | 'eloqua' | 'mailgun' | 'klaviyo' | 'resend' | 'postmark'>;
export type WorkProviderId = Extract<ProviderId, 'workfront' | 'asana' | 'jira' | 'linear'>;
export type TestSendProviderId = Extract<ProviderId, 'resend' | 'mailgun' | 'postmark' | 'smtp'>;
export type HrProviderId = Extract<ProviderId, 'bamboohr' | 'googledirectory' | 'entra' | 'workday' | 'rippling' | 'okta'>;
export type ChatProviderId = Extract<ProviderId, 'slack' | 'teams'>;
export type RenderVendorProviderId = Extract<ProviderId, 'litmus' | 'eoa'>;
export interface ConnectionConfig { provider: ProviderId; baseUrl: string; authUrl?: string; credentials: Record<string, string>; settings: Record<string, unknown> }
export interface RequestLog { method: string; path: string; status: number }
export interface MissingDependency { kind: string; name: string; body?: string; instructions: string }
/** People, not events: someone who opens twice or clicks two links counts once. */
export interface EmailMetrics { sent: number; opens: number; clicks: number; unsubscribes: number; bounces: number }
export interface EmailConnector {
  provider: ProviderId;
  /** Lists platform assets the email needs that don't exist yet, or no longer match. */
  preflight(pkg: Package): Promise<{ missing: MissingDependency[]; /** What a person has to know or do on the platform. */ notes?: string[] }>;
  /** Creates or updates a draft asset. Never sends or schedules. */
  deploy(input: { name: string; package: Package; externalId?: string }): Promise<{ externalId: string; url?: string; status: 'created' | 'updated'; requests: RequestLog[]; notes?: string[] }>;
  read(externalId: string): Promise<{ name: string; html: string; subject?: string }>;
  /**
   * How many people each message reached, in the order asked. Only for platforms that document a count of people.
   * A count the platform leaves out is an error, because reading it as zero would invent a result.
   */
  pullMetrics?(ids: string[]): Promise<EmailMetrics[]>;
}
export interface TestSendInput {
  to: string[];
  from?: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
}
export interface TestSendResult {
  messageId: string;
  accepted: string[];
  provider: ProviderId;
}
export interface TestSendConnector {
  provider: ProviderId;
  sendTest(input: TestSendInput): Promise<TestSendResult>;
}
export type ChatNotificationKind =
  | 'review_requested'
  | 'review_approved'
  | 'changes_requested'
  | 'comment_mention'
  | 'signature_drift'
  | 'rollout_complete';
export interface ChatNotificationInput {
  kind: ChatNotificationKind;
  title: string;
  summary: string;
  url?: string;
  fields?: { label: string; value: string }[];
  actions?: { label: string; url: string }[];
}
export interface ChatConnector {
  provider: 'slack' | 'teams';
  notify(input: ChatNotificationInput): Promise<{ ok: boolean; status: number }>;
}
export interface RenderVendorConnector {
  provider: 'litmus' | 'eoa';
  submit(input: { name: string; subject: string; html: string; clients?: string[] }): Promise<{ testId: string; status: 'queued' | 'running' | 'done'; previewUrl?: string }>;
  status(testId: string): Promise<{ testId: string; status: 'queued' | 'running' | 'done' | 'failed'; captures: { client: string; imageUrl: string; status: string }[] }>;
}
/** `ok` is true only when `state` is. `not_checked` means nothing was learned, and `detail` says how to find out. */
export interface VerifyResult {
  ok: boolean;
  state: 'ok' | 'failed' | 'not_checked';
  provider: ProviderId;
  latencyMs: number;
  detail: string;
  account?: string;
}
export interface WorkConnector {
  provider: ProviderId;
  getBrief(taskId: string): Promise<{ id: string; title: string; text: string; url?: string }>;
  comment(taskId: string, text: string): Promise<void>;
}
export interface ReviewConnector {
  provider: 'veeva';
  submit(input: { name: string; pdf: Uint8Array }): Promise<{ externalId: string }>;
  status(externalId: string): Promise<{ state: string; approved: boolean }>;
}
/**
 * A website's own editor. Galley only ever leaves a draft there: a person publishes it, on the site.
 * To add another one: write this interface in its own file, list it in PROVIDERS with kind 'cms', and add it to `cmsConnector`.
 * `deploy` must compare what the site kept with what was sent, and must never change a page that visitors can already see.
 */
export interface CmsConnector {
  provider: ProviderId;
  preflight(page: WebPage): Promise<{ missing: MissingDependency[]; notes?: string[] }>;
  deploy(input: { name: string; page: WebPage; externalId?: string }): Promise<{ externalId: string; url?: string; status: 'created' | 'updated'; requests: RequestLog[]; notes?: string[] }>;
  read(externalId: string): Promise<{ name: string; html: string; status: string }>;
}
export interface AssetFolder { path: string; folders: { name: string; path: string }[]; images: { name: string; path: string; title: string }[]; /** Pass as `path` to read on. */ next?: string }
/** A picture library. Read only: Galley copies approved pictures in and never writes back. */
export interface AssetConnector {
  provider: ProviderId;
  browse(path: string): Promise<AssetFolder>;
  fetch(path: string): Promise<{ name: string; title: string; body: Buffer }>;
}

export type HrFact = 'name' | 'title' | 'department' | 'office' | 'phone' | 'mobile';
/** A detail that is absent is unknown and changes nothing. An empty one is known to be empty. */
export interface HrPerson { /** The HR system's own ID, which survives a new name or address. */ key: string; email: string; /** null when the system did not say. */ active: boolean | null; facts: Partial<Record<HrFact, string>>; groups?: string[] | undefined; /** The mail system the person has a mailbox in. Empty when they have none there; left out when the system cannot know. */ mail?: 'google' | 'microsoft' | '' }
/** Somewhere that knows a company's people: an HR system or a mail directory. Read only. To add another one, implement this and list it in PROVIDERS. */
export interface HrConnector { provider: ProviderId; /** Whose word this counts as when sources disagree. */ source: 'hr' | 'entra' | 'google'; /** What is requested beyond name, title and status, for the audit log. */ fields: readonly string[]; /** The whole company, or an error. Never part of it. */ people(): Promise<HrPerson[]> }
/** `html` is the signature this address has now. */
export interface MailboxAlias { address: string; isPrimary: boolean; verified: boolean; html: string }
/** A mail service that keeps signatures. */
export interface MailboxConnector {
  provider: ProviderId; maxChars: number;
  read(email: string): Promise<{ address: string; html: string }>;
  /** Answers with what the service stored, which may differ from what was sent. */
  write(email: string, html: string): Promise<{ address: string; html: string }>;
  /** Lists configured send-as aliases for the mailbox. */
  listAliases?(email: string): Promise<MailboxAlias[]>;
  /** Updates the signature for a specific send-as alias and returns what the service stored. */
  writeAlias?(email: string, sendAsEmail: string, html: string): Promise<{ address: string; html: string }>;
}
export interface GmailConnector extends MailboxConnector {
  provider: 'gmail';
  listAliases(email: string): Promise<MailboxAlias[]>;
  writeAlias(email: string, sendAsEmail: string, html: string): Promise<{ address: string; html: string }>;
}
