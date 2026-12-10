CREATE TABLE "analysis_continuations" (
	"attempt_key" text PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"pending_prompt" text
);
--> statement-breakpoint
ALTER TABLE "analysis_continuations" ADD CONSTRAINT "analysis_continuations_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;