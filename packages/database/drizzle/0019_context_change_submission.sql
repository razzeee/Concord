ALTER TABLE "context_drafts" ADD COLUMN "submission_hash" text;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "review_input_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "last_saved_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_last_saved_by_user_id_users_id_fk" FOREIGN KEY ("last_saved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;