ALTER TABLE "rev_engine_findings" RENAME TO "code_review_findings";--> statement-breakpoint
ALTER TABLE "rev_engine_reviews" RENAME TO "code_reviews";--> statement-breakpoint
ALTER TABLE "code_review_findings" DROP CONSTRAINT "rev_engine_finding_lines_valid";--> statement-breakpoint
ALTER TABLE "code_review_findings" DROP CONSTRAINT "rev_engine_finding_severity_decision_valid";--> statement-breakpoint
ALTER TABLE "code_reviews" DROP CONSTRAINT "rev_engine_review_mode_valid";--> statement-breakpoint
ALTER TABLE "code_review_findings" DROP CONSTRAINT "rev_engine_findings_workspace_id_workspaces_id_fk";
--> statement-breakpoint
ALTER TABLE "code_review_findings" DROP CONSTRAINT "rev_engine_findings_review_id_rev_engine_reviews_id_fk";
--> statement-breakpoint
ALTER TABLE "code_review_findings" DROP CONSTRAINT "rev_engine_findings_decided_by_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "code_reviews" DROP CONSTRAINT "rev_engine_reviews_workspace_id_workspaces_id_fk";
--> statement-breakpoint
ALTER TABLE "code_reviews" DROP CONSTRAINT "rev_engine_reviews_created_by_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "code_reviews" DROP CONSTRAINT "rev_engine_review_session_workspace_fk";
--> statement-breakpoint
DROP INDEX "rev_engine_finding_review_idx";--> statement-breakpoint
DROP INDEX "rev_engine_review_workspace_session_idx";--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_findings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_findings_review_id_code_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."code_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_findings_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_reviews" ADD CONSTRAINT "code_reviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_reviews" ADD CONSTRAINT "code_reviews_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_reviews" ADD CONSTRAINT "code_review_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_review_finding_review_idx" ON "code_review_findings" USING btree ("workspace_id","review_id");--> statement-breakpoint
CREATE INDEX "code_review_workspace_session_idx" ON "code_reviews" USING btree ("workspace_id","analysis_session_id","created_at");--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_finding_lines_valid" CHECK ("code_review_findings"."start_line" > 0 and "code_review_findings"."end_line" >= "code_review_findings"."start_line" and "code_review_findings"."verifiers_confirmed" >= 0);--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_finding_severity_decision_valid" CHECK ("code_review_findings"."severity" in ('low', 'medium', 'high', 'critical') and "code_review_findings"."decision" in ('open', 'fixed', 'dismissed'));--> statement-breakpoint
ALTER TABLE "code_reviews" ADD CONSTRAINT "code_review_mode_valid" CHECK ("code_reviews"."mode" in ('human', 'agent') and "code_reviews"."status" in ('completed', 'failed'));