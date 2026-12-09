ALTER TABLE "interactive_threads" ADD COLUMN "merge_revision" text;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "pull_request_closed" boolean DEFAULT false NOT NULL;