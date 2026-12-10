ALTER TABLE "context_drafts" ADD COLUMN "publication_error" text;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "publication_failure_code" text;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "branch_check_request_id" uuid;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "branch_check_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "next_branch_check_at" timestamp with time zone DEFAULT now() + random() * interval '15 minutes' NOT NULL;