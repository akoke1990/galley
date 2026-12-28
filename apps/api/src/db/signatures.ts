import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { BrandBook, Doc, LibraryConfig, PersonField } from '@galley/ast';
import { connections, emails, tenants } from './schema.js';

const id = () => text('id').primaryKey().default(sql`replace(gen_random_uuid()::text, '-', '')`);
const at = (n: string) => timestamp(n, { withTimezone: true });
const created = () => at('created_at').notNull().defaultNow();
const tenant = () => text('tenant_id').notNull().references(() => tenants.id);

/** Where a detail came from. HR wins over the directory, the directory over a file, and a file over details typed in. */
export const SOURCES = ['hr', 'scim', 'csv', 'hand'] as const;
export type Source = (typeof SOURCES)[number];
/** Work details one source supplied. `office` is a name; its address and country may come from the office list instead. */
export type SourceFacts = Partial<Record<Exclude<PersonField, 'email' | 'photo'> | 'country', string>> & { groups?: string[] };
export interface SourceRecord { key: string | null; active: boolean; at: string; facts: SourceFacts; /** Set when a full HR read no longer lists the person. Someone has to look; Galley does not guess that they left. */ missing?: boolean }
export interface Correction { value: string; by: 'person' | 'admin'; at: string }

/** People who get a signature. They are not Galley users: nothing here can sign in, and nobody here takes a seat. */
export const employees = pgTable('employees', {
  id: id(), tenantId: tenant(), email: text('email').notNull(), sources: jsonb('sources').$type<Partial<Record<Source, SourceRecord>>>().notNull().default({}),
  /** Kept apart from the sources, so the next sync cannot undo what a person corrected. */
  edits: jsonb('edits').$type<Partial<Record<PersonField, Correction>>>().notNull().default({}),
  photoId: text('photo_id'), /** Microsoft's permanent ID for the account, kept from the first time Outlook asks. User names can change hands; this cannot. */ outlookId: text('outlook_id'), pilot: boolean('pilot').notNull().default(false), leftAt: at('left_at'),
  /** A personal page for corrections and copying. Only the hash is stored. */
  linkHash: text('link_hash').unique(), linkExpiresAt: at('link_expires_at'), createdAt: created(), updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('employees_email').on(t.tenantId, t.email)]);

export interface Office { name: string; address: string; country: string }
export interface OutlookSettings { directoryId: string; clientId: string }
export const signatureSettings = pgTable('signature_settings', {
  tenantId: text('tenant_id').primaryKey().references(() => tenants.id), offices: jsonb('offices').$type<Office[]>().notNull().default([]), selfFields: jsonb('self_fields').$type<PersonField[]>().notNull().default([]),
  outlook: jsonb('outlook').$type<OutlookSettings>(), hrSyncedAt: at('hr_synced_at'),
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
  doc: jsonb('doc').$type<Doc>().notNull(), brand: jsonb('brand').$type<BrandBook>().notNull(), library: jsonb('library').$type<LibraryConfig>().notNull(), /** Where Outlook may use it. */ outlook: boolean('outlook').notNull().default(false),
  createdBy: text('created_by').notNull(), createdAt: created(),
}, (t) => [uniqueIndex('signature_releases_version').on(t.emailId, t.contentHash, t.outputHash)]);

export type RolloutAudience = 'pilot' | 'everyone' | 'restore' | 'check';
export const signatureRollouts = pgTable('signature_rollouts', { id: id(), tenantId: tenant(), connectionId: text('connection_id').notNull().references(() => connections.id), audience: text('audience').$type<RolloutAudience>().notNull(), status: text('status').$type<'running' | 'done'>().notNull().default('running'), createdBy: text('created_by').notNull(), finishedAt: at('finished_at'), createdAt: created() }, (t) => [index('signature_rollouts_tenant').on(t.tenantId, t.createdAt)]);
export type ResultStatus = 'waiting' | 'working' | 'done' | 'failed' | 'skipped';
export const signatureResults = pgTable('signature_results', {
  id: id(), rolloutId: text('rollout_id').notNull().references(() => signatureRollouts.id, { onDelete: 'cascade' }), employeeId: text('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }), releaseId: text('release_id').references(() => signatureReleases.id),
  status: text('status').$type<ResultStatus>().notNull().default('waiting'), message: text('message'), attempts: integer('attempts').notNull().default(0), updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('signature_results_person').on(t.rolloutId, t.employeeId), index('signature_results_employee').on(t.employeeId)]);

/** What Galley knows about one person's mailbox. The signature found there before the first overwrite is kept encrypted. */
export const signatureMailboxes = pgTable('signature_mailboxes', {
  id: id(), tenantId: tenant(), employeeId: text('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }), /** Which mail service, not which connection: connecting again must not lose, or replace, what was saved. */ service: text('service').notNull(),
  original: text('original'), originalAt: at('original_at'), releaseId: text('release_id').references(() => signatureReleases.id), /** Hash of what Galley sent. */ sentHash: text('sent_hash'), /** Fingerprint of what the mail service then stored, which is never the same text. */ storedPrint: text('stored_print'),
  appliedAt: at('applied_at'), restoredAt: at('restored_at'), checkedAt: at('checked_at'), drifted: boolean('drifted').notNull().default(false),
}, (t) => [uniqueIndex('signature_mailboxes_person').on(t.employeeId, t.service)]);
