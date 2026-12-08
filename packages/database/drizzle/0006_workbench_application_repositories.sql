ALTER TYPE "public"."repository_kind" ADD VALUE 'application';--> statement-breakpoint
DROP INDEX "application_index_run_workspace_current_unique";--> statement-breakpoint
DROP INDEX "repository_connection_workspace_kind_unique";--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "application_connection_id" uuid;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "application_source_generation" integer;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "description_url" text;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "description" text;--> statement-breakpoint
CREATE UNIQUE INDEX "application_index_run_connection_current_unique" ON "application_index_runs" USING btree ("connection_id") WHERE "application_index_runs"."current" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_connection_singleton_unique" ON "repository_connections" USING btree ("workspace_id","kind") WHERE "repository_connections"."kind" = 'context' or ("repository_connections"."kind" = 'primary_application' and "repository_connections"."deleted_at" is null);