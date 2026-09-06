ALTER TABLE "command_executions" ADD COLUMN "signed_body_digest" text;--> statement-breakpoint
ALTER TABLE "command_executions" ADD COLUMN "cancellation_operation_id" uuid;--> statement-breakpoint
ALTER TABLE "command_executions" ADD COLUMN "stale" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "command_executions" ADD COLUMN "result" jsonb;--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_executions_cancellation_operation_id_unique" UNIQUE("cancellation_operation_id");