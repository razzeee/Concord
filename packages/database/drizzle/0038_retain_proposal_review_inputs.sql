CREATE TABLE "proposal_review_inputs" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"draft_id" uuid NOT NULL,
	"instruction" text NOT NULL,
	"evidence" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "proposal_review_inputs" ADD CONSTRAINT "proposal_review_inputs_session_id_analysis_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."analysis_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposal_review_inputs" ADD CONSTRAINT "proposal_review_inputs_draft_id_context_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."context_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "proposal_review_draft_idx" ON "proposal_review_inputs" USING btree ("draft_id");