ALTER TABLE "employees" ADD COLUMN IF NOT EXISTS "event_badge" text;
--> statement-breakpoint
ALTER TABLE "signature_rollouts" ADD COLUMN IF NOT EXISTS "include_aliases" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sla_reminder_log" (
	"stage_id" text PRIMARY KEY NOT NULL REFERENCES "public"."review_stages"("id") ON DELETE cascade ON UPDATE no action,
	"tenant_id" text NOT NULL REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action,
	"reminded_day" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sla_reminder_log_tenant_day" ON "sla_reminder_log" USING btree ("tenant_id","reminded_day");
