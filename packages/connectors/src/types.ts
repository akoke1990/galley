import type { Package, WebPage } from '@galley/compiler';

export type ProviderId = 'sfmc' | 'marketo' | 'braze' | 'ajo' | 'eloqua' | 'veeva' | 'workfront' | 'asana' | 'aem' | 'bamboohr' | 'googledirectory' | 'entra' | 'gmail' | 'mailgun' | 'wordpress';
export type EmailProviderId = Extract<ProviderId, 'sfmc' | 'marketo' | 'braze' | 'ajo' | 'eloqua' | 'mailgun'>;
export type WorkProviderId = Extract<ProviderId, 'workfront' | 'asana'>;
export interface ConnectionConfig { provider: ProviderId; baseUrl: string; authUrl?: string; credentials: Record<string, string>; settings: Record<string, unknown> }
export interface RequestLog { method: string; path: string; status: number }
export interface MissingDependency { kind: string; name: string; body?: string; instructions: string }
export interface EmailConnector {
  provider: ProviderId;
  /** Lists platform assets the email needs that don't exist yet, or no longer match. */
  preflight(pkg: Package): Promise<{ missing: MissingDependency[]; /** What a person has to know or do on the platform. */ notes?: string[] }>;
  /** Creates or updates a draft asset. Never sends or schedules. */
  deploy(input: { name: string; package: Package; externalId?: string }): Promise<{ externalId: string; url?: string; status: 'created' | 'updated'; requests: RequestLog[]; notes?: string[] }>;
  read(externalId: string): Promise<{ name: string; html: string; subject?: string }>;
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
/** A mail service that keeps signatures. */
export interface MailboxConnector {
  provider: ProviderId; maxChars: number;
  read(email: string): Promise<{ address: string; html: string }>;
  /** Answers with what the service stored, which may differ from what was sent. */
  write(email: string, html: string): Promise<{ address: string; html: string }>;
}
