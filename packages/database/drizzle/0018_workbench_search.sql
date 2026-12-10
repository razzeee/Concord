CREATE TABLE "workbench_search_entries" (
	"thread_id" uuid NOT NULL,
	"entry_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"prompt" text,
	"folded_text" text NOT NULL,
	"folded_prompt" text,
	"link_id" text NOT NULL,
	"terms" text[] NOT NULL,
	"speaker" text NOT NULL,
	"timestamp" timestamp with time zone NOT NULL,
	CONSTRAINT "workbench_search_entries_thread_id_entry_id_pk" PRIMARY KEY("thread_id","entry_id")
);
--> statement-breakpoint
CREATE TABLE "workbench_search_state" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"last_entry_id" bigint DEFAULT 0 NOT NULL,
	"before_entry_id" bigint,
	"complete" boolean DEFAULT false NOT NULL,
	"journal_identity" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "started_by_schedule" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "interactive_threads" SET "started_by_schedule" = true
WHERE "schedule_id" IS NOT NULL OR "schedule_run_id" IS NOT NULL
OR EXISTS (
  SELECT 1 FROM "workspace_schedule_runs"
  WHERE "workspace_schedule_runs"."thread_id" = "interactive_threads"."id"
);--> statement-breakpoint
ALTER TABLE "workbench_search_entries" ADD CONSTRAINT "workbench_search_entries_thread_id_workbench_search_state_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."workbench_search_state"("thread_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_search_state" ADD CONSTRAINT "workbench_search_state_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workbench_search_entries_terms_idx" ON "workbench_search_entries" USING gin ("terms");
