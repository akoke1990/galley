CREATE TABLE "password_links" (
	"user_id" text PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "sso_providers" (
	"id" text PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"tenant_id" text NOT NULL,
	"issuer" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"groups_claim" text DEFAULT 'groups' NOT NULL,
	"proven_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "password_links" ADD CONSTRAINT "password_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sso_providers" ADD CONSTRAINT "sso_providers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sso_providers_issuer" ON "sso_providers" USING btree ("tenant_id","issuer");--> statement-breakpoint
-- Carries the one service a company could have before into the new table. The secret stays encrypted as it is, and links to people are kept by issuer.
INSERT INTO "sso_providers" ("tenant_id", "issuer", "client_id", "client_secret", "enabled", "groups_claim", "proven_at", "updated_at")
SELECT "tenant_id", "issuer", "client_id", "client_secret", "enabled", "groups_claim", "proven_at", "updated_at" FROM "sso_configs" WHERE "issuer" IS NOT NULL AND "client_id" IS NOT NULL AND "client_secret" IS NOT NULL;--> statement-breakpoint
-- "Required" used to count only while the service was on. It now stands alone, so it must not outlive a service that was off or incomplete.
UPDATE "sso_configs" SET "required" = false WHERE NOT "enabled" OR "issuer" IS NULL OR "client_id" IS NULL OR "client_secret" IS NULL;--> statement-breakpoint
ALTER TABLE "sso_configs" DROP COLUMN "issuer";--> statement-breakpoint
ALTER TABLE "sso_configs" DROP COLUMN "client_id";--> statement-breakpoint
ALTER TABLE "sso_configs" DROP COLUMN "client_secret";--> statement-breakpoint
ALTER TABLE "sso_configs" DROP COLUMN "enabled";--> statement-breakpoint
ALTER TABLE "sso_configs" DROP COLUMN "groups_claim";--> statement-breakpoint
ALTER TABLE "sso_configs" DROP COLUMN "proven_at";