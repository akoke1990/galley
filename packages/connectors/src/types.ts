import type { Package, WebPage } from '@galley/compiler';

export type ProviderId = 'sfmc' | 'marketo' | 'braze' | 'ajo' | 'eloqua' | 'veeva' | 'workfront' | 'asana' | 'aem' | 'mailgun' | 'wordpress';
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
