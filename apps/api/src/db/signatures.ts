import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { BrandBook, Doc, LibraryConfig, PersonField } from '@galley/ast';
import { connections, emails, tenants } from './schema.js';

const id = () => text('id').primaryKey().default(sql`replace(gen_random_uuid()::text, '-', '')`);
const at = (n: string) => timestamp(n, { withTimezone: true });
const created = () => at('created_at').notNull().defaultNow();
const tenant = () => text('tenant_id').notNull().references(() => tenants.id);

/** Where a detail came from, strongest first. HR knows the job, the two mail directories know the account, and SCIM, files and typed-in details fill what is left. */
export const SOURCES = ['hr', 'entra', 'google', 'scim', 'csv', 'hand'] as const;
export type Source = (typeof SOURCES)[number];
/** Work details one source supplied. `office` is a name; its address and country may come from the office list instead. */
export type SourceFacts = Partial<Record<Exclude<PersonField, 'email' | 'photo'> | 'country' | 'mail', string>> & { groups?: string[] };
/** Where someone reads and writes mail. It decides how their signature gets there. */
export type MailSystem = 'google' | 'microsoft';
export interface SourceRecord { key: string | null; active: boolean; at: string; facts: SourceFacts; /** Set when a full read no longer lists the person. Someone has to look; Galley does not guess that they left. */ missing?: boolean }
export interface Correction { value: string; by: 'person' | 'admin'; at: string }

/** People who get a signature. They are not Galley users: nothing here can sign in, and nobody here takes a seat. */
export const employees = pgTable('employees', {
  id: id(), tenantId: tenant(), email: text('email').notNull(), sources: jsonb('sources').$type<Partial<Record<Source, SourceRecord>>>().notNull().default({}),
  /** Kept apart from the sources, so the next sync cannot undo what a person corrected. */
  edits: jsonb('edits').$type<Partial<Record<PersonField, Correction>>>().notNull().default({}),
  photoId: text('photo_id'), /** Microsoft's permanent ID for the account, kept from the first time Outlook asks. User names can change hands; this cannot. */ outlookId: text('outlook_id'), /** Chosen by an admin. Empty means the rules or the sources decide. */ mailSystem: text('mail_system').$type<MailSystem>(), pilot: boolean('pilot').notNull().default(false), eventBadge: text('event_badge'), leftAt: at('left_at'),
  /** A personal page for corrections and copying. Only the hash is stored. */
  linkHash: text('link_hash').unique(), linkExpiresAt: at('link_expires_at'), createdAt: created(), updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('employees_email').on(t.tenantId, t.email)]);

export interface Office { name: string; address: string; country: string }
export interface OutlookSettings { directoryId: string; clientId: string }
/** Says which mail system a group of people uses. Read from the top, like the signature rules. */
export interface MailRule { match: RuleMatch & { domains?: string[] }; system: MailSystem }
export const signatureSettings = pgTable('signature_settings', {
  tenantId: text('tenant_id').primaryKey().references(() => tenants.id), offices: jsonb('offices').$type<Office[]>().notNull().default([]), selfFields: jsonb('self_fields').$type<PersonField[]>().notNull().default([]),
  outlook: jsonb('outlook').$type<OutlookSettings>(), mailRules: jsonb('mail_rules').$type<MailRule[]>().notNull().default([]),
  /** When each source was last read in full. */
  syncedAt: jsonb('synced_at').$type<Partial<Record<Source, string>>>().notNull().default({}),
  /** Set once when the demo samples are added, so samples someone deleted do not come back. */
  samplesAt: at('samples_at'), updatedAt: at('updated_at').notNull().defaultNow(),
});
/** What an import would do, kept for an hour so that exactly what was previewed is applied. Personal data, so it is erased afterwards. */
export const peopleImports = pgTable('people_imports', { id: id(), tenantId: tenant(), source: text('source').$type<Source>().notNull(), rows: jsonb('rows').$type<unknown>().notNull(), options: jsonb('options').$type<{ complete: boolean; missingLeft: boolean }>().notNull(), digest: text('digest').notNull(), createdBy: text('created_by').notNull(), expiresAt: at('expires_at').notNull(), createdAt: created() });

/** Every list that is filled in must match. An empty rule matches everyone. */
export interface RuleMatch { departments?: string[]; offices?: string[]; countries?: string[]; groups?: string[] }
export const signatureRules = pgTable('signature_rules', { id: id(), tenantId: tenant(), position: integer('position').notNull(), emailId: text('email_id').notNull().references(() => emails.id), match: jsonb('match').$type<RuleMatch>().notNull().default({}), createdAt: created() }, (t) => [index('signature_rules_tenant').on(t.tenantId, t.position)]);

/** An approved design as it was when a person released it. Mailboxes and Outlook read this, never the draft someone is working on. */
export const signatureReleases = pgTable('signature_releases', {
  id: id(), tenantId: tenant(), emailId: text('email_id').notNull().references(() => emails.id), contentHash: text('content_hash').notNull(), outputHash: text('output_hash').notNull(), name: text('name').notNull(),
  doc: jsonb('doc').$type<Doc>().notNull(), brand: jsonb('brand').$type<BrandBook>().notNull(), library: jsonb('library').$type<LibraryConfig>().notNull(),
  createdBy: text('created_by').notNull(), createdAt: created(),
}, (t) => [uniqueIndex('signature_releases_version').on(t.emailId, t.contentHash, t.outputHash)]);

/** `scheduled` brings people up to date by itself. It leaves out whoever had theirs undone or changed it themselves. */
export type RolloutAudience = 'pilot' | 'everyone' | 'scheduled' | 'restore' | 'check';
export const signatureRollouts = pgTable('signature_rollouts', { id: id(), tenantId: tenant(), /** The Google connection. Empty when a run only reaches people on Microsoft 365. */ connectionId: text('connection_id').references(() => connections.id), audience: text('audience').$type<RolloutAudience>().notNull(), includeAliases: boolean('include_aliases').notNull().default(false), status: text('status').$type<'running' | 'done'>().notNull().default('running'), createdBy: text('created_by').notNull(), finishedAt: at('finished_at'), createdAt: created() }, (t) => [index('signature_rollouts_tenant').on(t.tenantId, t.createdAt)]);
export type ResultStatus = 'waiting' | 'working' | 'done' | 'failed' | 'skipped';
export const signatureResults = pgTable('signature_results', {
  id: id(), rolloutId: text('rollout_id').notNull().references(() => signatureRollouts.id, { onDelete: 'cascade' }), employeeId: text('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }), /** Which system this result is about. */ system: text('system').$type<MailSystem>().notNull(), releaseId: text('release_id').references(() => signatureReleases.id),
  status: text('status').$type<ResultStatus>().notNull().default('waiting'), message: text('message'), attempts: integer('attempts').notNull().default(0), updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('signature_results_person').on(t.rolloutId, t.employeeId, t.system), index('signature_results_employee').on(t.employeeId)]);

/** One more address someone sends as. `original` is encrypted. `print` is the fingerprint of what Gmail stored after Galley wrote. */
export interface SavedAlias { address: string; original: string; print: string }
/**
 * What Galley knows about one person in one mail system. In Gmail, Galley writes to the mailbox, and the signature found
 * there first is kept encrypted. In Outlook nothing is written: `releaseId` is what the add-in may have, and `fetchedAt` is
 * when it last asked. The two are different facts and are never shown as the same one.
 */
export const signatureMailboxes = pgTable('signature_mailboxes', {
  id: id(), tenantId: tenant(), employeeId: text('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }), /** Which mail service, not which connection: connecting again must not lose, or replace, what was saved. */ service: text('service').notNull(),
  original: text('original'), originalAt: at('original_at'), releaseId: text('release_id').references(() => signatureReleases.id), /** Hash of what Galley sent. */ sentHash: text('sent_hash'), /** Fingerprint of what the mail service then stored, which is never the same text. */ storedPrint: text('stored_print'),
  appliedAt: at('applied_at'), restoredAt: at('restored_at'), checkedAt: at('checked_at'), drifted: boolean('drifted').notNull().default(false),
  fetchedAt: at('fetched_at'), fetchedReleaseId: text('fetched_release_id').references(() => signatureReleases.id), /** Outlook on the web, Windows, Mac or a phone, as Outlook names itself. */ fetchedWith: text('fetched_with'),
  /** Send-as addresses Galley has written to, each with the signature it had before. */ aliases: jsonb('aliases').$type<SavedAlias[]>().notNull().default([]),
}, (t) => [uniqueIndex('signature_mailboxes_person').on(t.employeeId, t.service)]);
