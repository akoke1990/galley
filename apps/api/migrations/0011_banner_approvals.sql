ALTER TABLE "signature_mailboxes" ADD COLUMN "aliases" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "signature_banners" ADD COLUMN "library_id" text;--> statement-breakpoint
ALTER TABLE "signature_banners" ADD COLUMN "review" jsonb;--> statement-breakpoint
ALTER TABLE "signature_banners" ADD COLUMN "live" jsonb;--> statement-breakpoint
ALTER TABLE "signature_banners" ADD COLUMN "edited_by" text;--> statement-breakpoint
ALTER TABLE "signature_sync_schedules" ADD COLUMN "updated_by" text;--> statement-breakpoint
ALTER TABLE "signature_banners" ADD CONSTRAINT "signature_banners_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- A banner used to go live on its author's word alone. Each one now waits for the approvals its library asks for.
UPDATE "signature_banners" SET "status" = 'draft', "approved_hash" = NULL WHERE "status" IN ('active', 'paused');--> statement-breakpoint
UPDATE "signature_banners" b SET "edited_by" = b."created_by", "library_id" = (SELECT e."library_id" FROM "emails" e WHERE e."tenant_id" = b."tenant_id" AND e."channel" = 'signature' ORDER BY e."created_at" LIMIT 1);
