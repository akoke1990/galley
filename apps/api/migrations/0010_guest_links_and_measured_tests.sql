ALTER TABLE "ab_tests" ADD COLUMN "plan" jsonb DEFAULT '{"baseline":0.03,"lift":0.2}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "ab_tests" ADD COLUMN "connection_id" text;--> statement-breakpoint
ALTER TABLE "external_review_links" ADD COLUMN "review_id" text;--> statement-breakpoint
ALTER TABLE "external_review_links" ADD COLUMN "content_hash" text;--> statement-breakpoint
ALTER TABLE "external_review_links" ADD CONSTRAINT "external_review_links_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;