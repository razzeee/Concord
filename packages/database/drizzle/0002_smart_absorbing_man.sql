ALTER TABLE "session_events" ADD COLUMN "operation_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "events_operation_key_unique" ON "session_events" USING btree ("operation_key");