ALTER TABLE "command_executions" ADD COLUMN "workbench_dispatched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "command_requests" ADD COLUMN "workbench_capture" jsonb;