ALTER TABLE "code_reviews" ADD COLUMN "pull_request_url" text;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "story_revision" text;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "delivered_story_fingerprint" text;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "application_repository_url" text;