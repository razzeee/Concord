ALTER TABLE "interactive_threads" ADD COLUMN "result_schema" jsonb;
--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD COLUMN "result_schema" jsonb;
