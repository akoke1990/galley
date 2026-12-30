CREATE TABLE IF NOT EXISTS "signature_banners" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action,
	"name" text NOT NULL,
	"alt_text" text DEFAULT '' NOT NULL,
	"image_asset_id" text,
	"image_url" text,
	"target_url" text NOT NULL,
	"variant_b_asset_id" text,
	"variant_b_image_url" text,
	"variant_b_target_url" text,
	"variant_b_alt_text" text,
	"from_date" text,
	"to_date" text,
	"targeting" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"utm_campaign" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"approved_hash" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signature_banners_tenant" ON "signature_banners" USING btree ("tenant_id","status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signature_banner_events" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action,
	"banner_id" text NOT NULL REFERENCES "public"."signature_banners"("id") ON DELETE cascade ON UPDATE no action,
	"kind" text NOT NULL,
	"variant" text DEFAULT 'a' NOT NULL,
	"department" text DEFAULT '' NOT NULL,
	"country" text DEFAULT '' NOT NULL,
	"day" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "signature_banner_events_bucket" ON "signature_banner_events" USING btree ("banner_id","kind","variant","department","country","day");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signature_sync_schedules" (
	"tenant_id" text PRIMARY KEY NOT NULL REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action,
	"enabled" boolean DEFAULT false NOT NULL,
	"interval_minutes" integer DEFAULT 360 NOT NULL,
	"auto_rollout" boolean DEFAULT false NOT NULL,
	"connection_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_summary" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ab_tests" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action,
	"email_id" text NOT NULL REFERENCES "public"."emails"("id") ON DELETE cascade ON UPDATE no action,
	"name" text NOT NULL,
	"focus" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"variants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"winner_key" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ab_tests_email" ON "ab_tests" USING btree ("email_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "external_review_links" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action,
	"email_id" text NOT NULL REFERENCES "public"."emails"("id") ON DELETE cascade ON UPDATE no action,
	"token_hash" text NOT NULL UNIQUE,
	"reviewer_name" text NOT NULL,
	"reviewer_email" text NOT NULL,
	"stage_key" text,
	"can_comment" boolean DEFAULT true NOT NULL,
	"can_approve" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_review_links_email" ON "external_review_links" USING btree ("email_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "notification_channels" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action,
	"connection_id" text NOT NULL REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action,
	"events" jsonb DEFAULT '["review_requested","review_approved","changes_requested","signature_drift"]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notification_channels_tenant" ON "notification_channels" USING btree ("tenant_id");
