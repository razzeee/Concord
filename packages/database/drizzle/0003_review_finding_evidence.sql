ALTER TABLE "code_review_findings" ADD COLUMN "citation_verified" boolean;--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD COLUMN "rechecks" jsonb DEFAULT '[]'::jsonb NOT NULL;