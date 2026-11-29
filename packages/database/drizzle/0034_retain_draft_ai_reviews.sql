CREATE TABLE "draft_ai_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"draft_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"report" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "draft_ai_reviews" ADD CONSTRAINT "draft_ai_reviews_draft_id_context_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."context_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "draft_ai_reviews_latest_idx" ON "draft_ai_reviews" USING btree ("draft_id","requested_at","id");