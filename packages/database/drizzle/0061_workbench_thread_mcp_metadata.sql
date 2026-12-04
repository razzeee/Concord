ALTER TABLE "interactive_threads" ADD COLUMN "parent_thread_id" uuid;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "client_request_id" text;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_parent_thread_id_interactive_threads_id_fk" FOREIGN KEY ("parent_thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interactive_thread_parent_idx" ON "interactive_threads" USING btree ("parent_thread_id");--> statement-breakpoint
CREATE UNIQUE INDEX "interactive_thread_workspace_client_request_uidx" ON "interactive_threads" USING btree ("workspace_id","client_request_id") WHERE "interactive_threads"."client_request_id" is not null;
