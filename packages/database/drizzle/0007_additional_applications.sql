ALTER TYPE "public"."repository_kind" ADD VALUE 'application';--> statement-breakpoint
DROP INDEX "repository_connection_workspace_kind_unique";--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "application_connection_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_connection_workspace_kind_unique" ON "repository_connections" USING btree ("workspace_id","kind") WHERE "repository_connections"."kind" in ('context','primary_application');