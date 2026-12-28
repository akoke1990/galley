CREATE TABLE "employees" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL,
	"email" text NOT NULL,
	"sources" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"edits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"photo_id" text,
	"outlook_id" text,
	"mail_system" text,
	"pilot" boolean DEFAULT false NOT NULL,
	"left_at" timestamp with time zone,
	"link_hash" text,
	"link_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_link_hash_unique" UNIQUE("link_hash")
);
--> statement-breakpoint
CREATE TABLE "people_imports" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL,
	"source" text NOT NULL,
	"rows" jsonb NOT NULL,
	"options" jsonb NOT NULL,
	"digest" text NOT NULL,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signature_mailboxes" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL,
	"employee_id" text NOT NULL,
	"service" text NOT NULL,
	"original" text,
	"original_at" timestamp with time zone,
	"release_id" text,
	"sent_hash" text,
	"stored_print" text,
	"applied_at" timestamp with time zone,
	"restored_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"drifted" boolean DEFAULT false NOT NULL,
	"fetched_at" timestamp with time zone,
	"fetched_release_id" text,
	"fetched_with" text
);
--> statement-breakpoint
CREATE TABLE "signature_releases" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL,
	"email_id" text NOT NULL,
	"content_hash" text NOT NULL,
	"output_hash" text NOT NULL,
	"name" text NOT NULL,
	"doc" jsonb NOT NULL,
	"brand" jsonb NOT NULL,
	"library" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signature_results" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"rollout_id" text NOT NULL,
	"employee_id" text NOT NULL,
	"system" text NOT NULL,
	"release_id" text,
	"status" text DEFAULT 'waiting' NOT NULL,
	"message" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signature_rollouts" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL,
	"connection_id" text,
	"audience" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"created_by" text NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signature_rules" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL,
	"position" integer NOT NULL,
	"email_id" text NOT NULL,
	"match" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signature_settings" (
	"tenant_id" text PRIMARY KEY NOT NULL,
	"offices" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"self_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outlook" jsonb,
	"mail_rules" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"synced_at" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"samples_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scim_users" ADD COLUMN "work" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people_imports" ADD CONSTRAINT "people_imports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_mailboxes" ADD CONSTRAINT "signature_mailboxes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_mailboxes" ADD CONSTRAINT "signature_mailboxes_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_mailboxes" ADD CONSTRAINT "signature_mailboxes_release_id_signature_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."signature_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_mailboxes" ADD CONSTRAINT "signature_mailboxes_fetched_release_id_signature_releases_id_fk" FOREIGN KEY ("fetched_release_id") REFERENCES "public"."signature_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_releases" ADD CONSTRAINT "signature_releases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_releases" ADD CONSTRAINT "signature_releases_email_id_emails_id_fk" FOREIGN KEY ("email_id") REFERENCES "public"."emails"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_results" ADD CONSTRAINT "signature_results_rollout_id_signature_rollouts_id_fk" FOREIGN KEY ("rollout_id") REFERENCES "public"."signature_rollouts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_results" ADD CONSTRAINT "signature_results_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_results" ADD CONSTRAINT "signature_results_release_id_signature_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."signature_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_rollouts" ADD CONSTRAINT "signature_rollouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_rollouts" ADD CONSTRAINT "signature_rollouts_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_rules" ADD CONSTRAINT "signature_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_rules" ADD CONSTRAINT "signature_rules_email_id_emails_id_fk" FOREIGN KEY ("email_id") REFERENCES "public"."emails"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signature_settings" ADD CONSTRAINT "signature_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "employees_email" ON "employees" USING btree ("tenant_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "signature_mailboxes_person" ON "signature_mailboxes" USING btree ("employee_id","service");--> statement-breakpoint
CREATE UNIQUE INDEX "signature_releases_version" ON "signature_releases" USING btree ("email_id","content_hash","output_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "signature_results_person" ON "signature_results" USING btree ("rollout_id","employee_id","system");--> statement-breakpoint
CREATE INDEX "signature_results_employee" ON "signature_results" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "signature_rollouts_tenant" ON "signature_rollouts" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "signature_rules_tenant" ON "signature_rules" USING btree ("tenant_id","position");