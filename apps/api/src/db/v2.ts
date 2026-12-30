import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { EmailMetrics } from '@galley/connectors';
import type { ExperimentPlan } from '@galley/governance';
import { connections, emails, libraries, reviewStages, reviews, tenants } from './schema.js';
import type { RuleMatch } from './signatures.js';

const id = () => text('id').primaryKey().default(sql`replace(gen_random_uuid()::text, '-', '')`);
const at = (n: string) => timestamp(n, { withTimezone: true });
const created = () => at('created_at').notNull().defaultNow();
const tenant = () => text('tenant_id').notNull().references(() => tenants.id);

export type BannerStatus = 'draft' | 'active' | 'paused' | 'archived';
export type AbTestFocus = 'subject' | 'preheader' | 'headline' | 'cta' | 'mixed';
export type AbTestStatus = 'draft' | 'running' | 'completed';

export interface AbTestVariant {
  key: string;
  label: string;
  hypothesis?: string;
  subject?: string;
  preheader?: string;
  ops?: unknown[];
  /** Set by the server when the words came from AI. */
  ai?: { proposal: string; provider: string; model: string };
  /** The message on the sending platform that carried this version. */
  externalId?: string;
  /** Only ever what that platform reported, and when. */
  metrics?: EmailMetrics & { provider: string; source: string; sandbox: boolean; syncedAt: string };
}

/** One picture and where it leads. */
export interface BannerSide { assetId: string; alt: string; url: string; width: number; height: number }
export interface BannerSignature { stage: string; name: string; by: string; byName: string; at: string }
/** What people have been asked to sign, and who has. It counts only while `hash` still matches the banner. */
export interface BannerReview { hash: string; by: string; byName: string; at: string; signed: BannerSignature[]; sentBack?: { name: string; byName: string; note: string; at: string } }
/** Exactly what every stage signed. Signatures show this and never the columns beside it, which are the copy being worked on. */
export interface LiveBanner { hash: string; a: BannerSide; b: BannerSide | null; from: string | null; to: string | null; targeting: RuleMatch; utm: string | null; approvedAt: string; signed: BannerSignature[] }
/** Banners Outlook adds to signatures while a campaign runs, approved like anything else a customer sees. */
export const signatureBanners = pgTable('signature_banners', {
  id: id(),
  tenantId: tenant(),
  /** Whose Brand Book it follows and whose people approve it. It shows only in signatures from the same library. */
  libraryId: text('library_id').references(() => libraries.id),
  name: text('name').notNull(),
  altText: text('alt_text').notNull().default(''),
  imageAssetId: text('image_asset_id'),
  /** No longer read. Pictures come from the gallery, where they cannot change after someone approved them. */
  imageUrl: text('image_url'),
  targetUrl: text('target_url').notNull(),
  variantBAssetId: text('variant_b_asset_id'),
  variantBImageUrl: text('variant_b_image_url'),
  variantBTargetUrl: text('variant_b_target_url'),
  variantBAltText: text('variant_b_alt_text'),
  fromDate: text('from_date'),
  toDate: text('to_date'),
  targeting: jsonb('targeting').$type<RuleMatch>().notNull().default({}),
  utmCampaign: text('utm_campaign'),
  status: text('status').$type<BannerStatus>().notNull().default('draft'),
  approvedHash: text('approved_hash'),
  review: jsonb('review').$type<BannerReview | null>(),
  live: jsonb('live').$type<LiveBanner | null>(),
  createdBy: text('created_by').notNull(),
  editedBy: text('edited_by'),
  createdAt: created(),
  updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [index('signature_banners_tenant').on(t.tenantId, t.status)]);

/** Daily counts of how often each banner's picture was loaded and its link opened, by the sender's department and country. */
export const signatureBannerEvents = pgTable('signature_banner_events', {
  id: id(),
  tenantId: tenant(),
  bannerId: text('banner_id').notNull().references(() => signatureBanners.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'impression' | 'click'>().notNull(),
  variant: text('variant').$type<'a' | 'b'>().notNull().default('a'),
  department: text('department').notNull().default(''),
  country: text('country').notNull().default(''),
  day: text('day').notNull(),
  count: integer('count').notNull().default(0),
}, (t) => [
  uniqueIndex('signature_banner_events_bucket').on(t.bannerId, t.kind, t.variant, t.department, t.country, t.day),
]);

/** Scheduled HR/directory sync and drift-check configuration per tenant. */
export const signatureSyncSchedules = pgTable('signature_sync_schedules', {
  tenantId: text('tenant_id').primaryKey().references(() => tenants.id),
  enabled: boolean('enabled').notNull().default(false),
  intervalMinutes: integer('interval_minutes').notNull().default(360),
  autoRollout: boolean('auto_rollout').notNull().default(false),
  connectionIds: jsonb('connection_ids').$type<string[]>().notNull().default([]),
  lastRunAt: at('last_run_at'),
  lastSummary: jsonb('last_summary').$type<Record<string, unknown> | null>(),
  /** Scheduled rollouts act for this person and stop when they may no longer roll out signatures. */
  updatedBy: text('updated_by'),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

/** Governed A/B experiments attached to an email campaign. */
export const abTests = pgTable('ab_tests', {
  id: id(),
  tenantId: tenant(),
  emailId: text('email_id').notNull().references(() => emails.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  focus: text('focus').$type<AbTestFocus>().notNull(),
  status: text('status').$type<AbTestStatus>().notNull().default('draft'),
  variants: jsonb('variants').$type<AbTestVariant[]>().notNull().default([]),
  /** Fixed before results arrive: how many people click today, and the smallest improvement worth acting on. */
  plan: jsonb('plan').$type<ExperimentPlan>().notNull().default({ baseline: 0.03, lift: 0.2 }),
  connectionId: text('connection_id'),
  winnerKey: text('winner_key'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
  updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [index('ab_tests_email').on(t.emailId)]);

/** Zero-login external reviewer links, stored only as token hashes. */
export const externalReviewLinks = pgTable('external_review_links', {
  id: id(),
  tenantId: tenant(),
  emailId: text('email_id').notNull().references(() => emails.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  reviewerName: text('reviewer_name').notNull(),
  reviewerEmail: text('reviewer_email').notNull(),
  stageKey: text('stage_key'),
  canComment: boolean('can_comment').notNull().default(true),
  canApprove: boolean('can_approve').notNull().default(false),
  /** A link that can sign belongs to one review of one version. Without both it can only be used to read and comment. */
  reviewId: text('review_id').references(() => reviews.id, { onDelete: 'cascade' }),
  contentHash: text('content_hash'),
  expiresAt: at('expires_at').notNull(),
  revokedAt: at('revoked_at'),
  decidedAt: at('decided_at'),
  createdBy: text('created_by').notNull(),
  createdAt: created(),
}, (t) => [index('external_review_links_email').on(t.emailId)]);

/** Slack / Microsoft Teams notification routing rules per tenant. */
export const notificationChannels = pgTable('notification_channels', {
  id: id(),
  tenantId: tenant(),
  connectionId: text('connection_id').notNull().references(() => connections.id),
  events: jsonb('events').$type<string[]>().notNull().default(['review_requested', 'review_approved', 'changes_requested', 'signature_drift']),
  enabled: boolean('enabled').notNull().default(true),
  /** How the latest alert went, because nobody notices one that didn't come. */
  lastSentAt: at('last_sent_at'),
  lastError: text('last_error'),
  createdAt: created(),
}, (t) => [index('notification_channels_tenant').on(t.tenantId)]);

/** Deduplicates SLA overdue reminders so each review stage is reminded at most once per day. */
export const slaReminderLog = pgTable('sla_reminder_log', {
  stageId: text('stage_id').primaryKey().references(() => reviewStages.id, { onDelete: 'cascade' }),
  tenantId: tenant(),
  remindedDay: text('reminded_day').notNull(),
  sentAt: at('sent_at').notNull().defaultNow(),
}, (t) => [index('sla_reminder_log_tenant_day').on(t.tenantId, t.remindedDay)]);
