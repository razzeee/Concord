CREATE TYPE "public"."context_index_run_status" AS ENUM('pending', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "context_index_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"revision" text NOT NULL,
	"job_id" text NOT NULL,
	"status" "context_index_run_status" DEFAULT 'pending' NOT NULL,
	"current" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"artifact_count" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"retry_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_index_run_revision_valid" CHECK ("context_index_runs"."revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_index_run_attempts_nonnegative" CHECK ("context_index_runs"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "indexed_context_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"path" text NOT NULL,
	"stable_id" text,
	"type" text,
	"title" text,
	"status" text,
	"owners" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"capabilities" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"properties" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"markdown" text NOT NULL,
	"authoritative" boolean NOT NULL,
	"validation_errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"search_document" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "indexed_context_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"source_artifact_id" uuid NOT NULL,
	"resolved_target_artifact_id" uuid,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"target" text NOT NULL,
	"target_path" text,
	"start_offset" integer NOT NULL,
	"end_offset" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "indexed_context_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"source_artifact_id" uuid NOT NULL,
	"resolved_target_artifact_id" uuid,
	"key" text NOT NULL,
	"type" text NOT NULL,
	"target" text NOT NULL,
	"target_path" text
);
--> statement-breakpoint
ALTER TABLE "context_index_runs" ADD CONSTRAINT "context_index_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_index_runs" ADD CONSTRAINT "context_index_runs_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_context_artifacts" ADD CONSTRAINT "indexed_context_artifacts_run_id_context_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."context_index_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_artifact_run_id_unique" ON "indexed_context_artifacts" USING btree ("run_id","id");--> statement-breakpoint
ALTER TABLE "indexed_context_links" ADD CONSTRAINT "indexed_context_links_run_id_context_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."context_index_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_context_links" ADD CONSTRAINT "indexed_context_link_source_run_fk" FOREIGN KEY ("run_id","source_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_context_links" ADD CONSTRAINT "indexed_context_link_target_run_fk" FOREIGN KEY ("run_id","resolved_target_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_context_relationships" ADD CONSTRAINT "indexed_context_relationships_run_id_context_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."context_index_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_context_relationships" ADD CONSTRAINT "indexed_context_relationship_source_run_fk" FOREIGN KEY ("run_id","source_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_context_relationships" ADD CONSTRAINT "indexed_context_relationship_target_run_fk" FOREIGN KEY ("run_id","resolved_target_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "context_index_run_connection_revision_completed_unique" ON "context_index_runs" USING btree ("connection_id","revision") WHERE "context_index_runs"."status" = 'completed';--> statement-breakpoint
CREATE UNIQUE INDEX "context_index_run_workspace_current_unique" ON "context_index_runs" USING btree ("workspace_id") WHERE "context_index_runs"."current" = true;--> statement-breakpoint
CREATE INDEX "context_index_run_workspace_created_idx" ON "context_index_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_artifact_run_path_unique" ON "indexed_context_artifacts" USING btree ("run_id","path");--> statement-breakpoint
CREATE INDEX "indexed_context_artifact_run_stable_id_idx" ON "indexed_context_artifacts" USING btree ("run_id","stable_id");--> statement-breakpoint
CREATE INDEX "indexed_context_artifact_search_idx" ON "indexed_context_artifacts" USING gin (to_tsvector('simple', "search_document"));--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_link_run_key_unique" ON "indexed_context_links" USING btree ("run_id","key");--> statement-breakpoint
CREATE INDEX "indexed_context_link_target_idx" ON "indexed_context_links" USING btree ("run_id","resolved_target_artifact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_relationship_run_key_unique" ON "indexed_context_relationships" USING btree ("run_id","key");--> statement-breakpoint
CREATE INDEX "indexed_context_relationship_source_idx" ON "indexed_context_relationships" USING btree ("run_id","source_artifact_id");--> statement-breakpoint
CREATE INDEX "indexed_context_relationship_target_idx" ON "indexed_context_relationships" USING btree ("run_id","resolved_target_artifact_id");
