ALTER TABLE "interactive_threads" ADD COLUMN "started_by_schedule" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "interactive_threads" SET "started_by_schedule" = true
WHERE "schedule_id" IS NOT NULL OR "schedule_run_id" IS NOT NULL
OR EXISTS (
  SELECT 1 FROM "workspace_schedule_runs"
  WHERE "workspace_schedule_runs"."thread_id" = "interactive_threads"."id"
);
