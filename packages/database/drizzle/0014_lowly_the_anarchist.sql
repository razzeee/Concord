CREATE TYPE "public"."application_index_run_status" AS ENUM('pending', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE "application_index_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"revision" text NOT NULL,
	"source_url" text NOT NULL,
	"source_ref" text NOT NULL,
	"source_full_name" text,
	"source_generation" integer DEFAULT 1 NOT NULL,
	"job_id" text NOT NULL,
	"status" "application_index_run_status" DEFAULT 'pending' NOT NULL,
	"current" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"file_count" integer DEFAULT 0 NOT NULL,
	"symbol_count" integer DEFAULT 0 NOT NULL,
	"coverage" jsonb,
	"error_code" text,
	"retry_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_index_run_revision_valid" CHECK ("application_index_runs"."revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "application_index_run_attempts_nonnegative" CHECK ("application_index_runs"."attempts" >= 0),
	CONSTRAINT "application_index_run_source_generation_positive" CHECK ("application_index_runs"."source_generation" > 0),
	CONSTRAINT "application_index_run_counts_nonnegative" CHECK ("application_index_runs"."file_count" >= 0 and "application_index_runs"."symbol_count" >= 0),
	CONSTRAINT "application_index_run_completed_coverage_present" CHECK ("application_index_runs"."status" <> 'completed' or "application_index_runs"."coverage" is not null)
);
--> statement-breakpoint
CREATE TABLE "indexed_application_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"path" text NOT NULL,
	"language" text,
	"content" text NOT NULL,
	"byte_count" integer NOT NULL,
	"checksum" text NOT NULL,
	"search_document" text NOT NULL,
	CONSTRAINT "indexed_application_file_run_id_unique" UNIQUE("run_id","id"),
	CONSTRAINT "indexed_application_file_byte_count_nonnegative" CHECK ("indexed_application_files"."byte_count" >= 0),
	CONSTRAINT "indexed_application_file_checksum_valid" CHECK ("indexed_application_files"."checksum" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "indexed_application_symbols" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"start_line" integer NOT NULL,
	"start_column" integer NOT NULL,
	"end_line" integer NOT NULL,
	"end_column" integer NOT NULL,
	"search_document" text NOT NULL,
	CONSTRAINT "indexed_application_symbol_kind_valid" CHECK ("indexed_application_symbols"."kind" in ('function', 'class', 'interface', 'type_alias', 'enum', 'variable', 'method')),
	CONSTRAINT "indexed_application_symbol_location_valid" CHECK ("indexed_application_symbols"."start_line" > 0 and "indexed_application_symbols"."start_column" > 0 and "indexed_application_symbols"."end_line" > 0 and "indexed_application_symbols"."end_column" > 0 and ("indexed_application_symbols"."end_line" > "indexed_application_symbols"."start_line" or ("indexed_application_symbols"."end_line" = "indexed_application_symbols"."start_line" and "indexed_application_symbols"."end_column" >= "indexed_application_symbols"."start_column")))
);
--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "pending_forgejo_connection_id" uuid;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "pending_external_repository_id" bigint;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "pending_full_name" text;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "pending_default_branch" text;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "pending_source_generation" integer;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "source_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_revisions" ADD COLUMN "source_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "application_index_runs" ADD CONSTRAINT "application_index_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_index_runs" ADD CONSTRAINT "application_index_runs_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_application_files" ADD CONSTRAINT "indexed_application_files_run_id_application_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."application_index_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_application_symbols" ADD CONSTRAINT "indexed_application_symbols_run_id_application_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."application_index_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "indexed_application_symbols" ADD CONSTRAINT "indexed_application_symbol_file_run_fk" FOREIGN KEY ("run_id","file_id") REFERENCES "public"."indexed_application_files"("run_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_index_run_source_revision_completed_unique" ON "application_index_runs" USING btree ("connection_id","revision","source_generation") WHERE "application_index_runs"."status" = 'completed';--> statement-breakpoint
CREATE UNIQUE INDEX "application_index_run_workspace_current_unique" ON "application_index_runs" USING btree ("workspace_id") WHERE "application_index_runs"."current" = true;--> statement-breakpoint
CREATE INDEX "application_index_run_workspace_created_idx" ON "application_index_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_application_file_run_path_unique" ON "indexed_application_files" USING btree ("run_id","path");--> statement-breakpoint
CREATE INDEX "indexed_application_file_search_idx" ON "indexed_application_files" USING gin (to_tsvector('simple', "search_document"));--> statement-breakpoint
CREATE INDEX "indexed_application_symbol_run_name_idx" ON "indexed_application_symbols" USING btree ("run_id","name");--> statement-breakpoint
CREATE INDEX "indexed_application_symbol_search_idx" ON "indexed_application_symbols" USING gin (to_tsvector('simple', "search_document"));--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connections_pending_forgejo_connection_id_forgejo_connections_id_fk" FOREIGN KEY ("pending_forgejo_connection_id") REFERENCES "public"."forgejo_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connection_source_generation_positive" CHECK ("repository_connections"."source_generation" > 0);--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connection_pending_source_generation_positive" CHECK ("repository_connections"."pending_source_generation" is null or "repository_connections"."pending_source_generation" > 0);--> statement-breakpoint
ALTER TABLE "repository_revisions" ADD CONSTRAINT "repository_revision_source_generation_positive" CHECK ("repository_revisions"."source_generation" > 0);