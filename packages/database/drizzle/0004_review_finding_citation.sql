ALTER TABLE "code_review_findings" ADD COLUMN "citation" jsonb;--> statement-breakpoint
ALTER TABLE "code_reviews" ADD COLUMN "repository_pin" jsonb;