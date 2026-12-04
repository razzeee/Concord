ALTER TABLE "sessions" ADD COLUMN "impersonator_id" uuid REFERENCES "users"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "original_session_id" uuid REFERENCES "sessions"("id") ON DELETE cascade;
--> statement-breakpoint
CREATE INDEX "sessions_original_session_idx" ON "sessions" USING btree ("original_session_id");
--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "impersonator_id" uuid REFERENCES "users"("id") ON DELETE set null;
