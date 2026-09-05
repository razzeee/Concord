ALTER TABLE "analysis_session_findings" ADD COLUMN "execution_provenance" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD COLUMN "execution_provenance" jsonb NOT NULL;