CREATE TYPE "public"."analysis_session_lifecycle" AS ENUM('queued', 'running', 'completed', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."analysis_session_source_availability" AS ENUM('available', 'unavailable');--> statement-breakpoint
CREATE TYPE "public"."analysis_session_source_kind" AS ENUM('context', 'code');--> statement-breakpoint
CREATE TYPE "public"."analysis_session_uncertainty" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TABLE "analysis_session_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"operation_id" uuid NOT NULL,
	"job_id" text,
	"status" "analysis_session_lifecycle" DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"error_message" text,
	"error_retryable" boolean,
	"retry_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_session_attempts_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "analysis_session_attempt_session_id_unique" UNIQUE("analysis_session_id","id"),
	CONSTRAINT "analysis_session_attempt_number_positive" CHECK ("analysis_session_attempts"."attempt_number" > 0),
	CONSTRAINT "analysis_session_attempt_error_complete" CHECK (
    ("analysis_session_attempts"."error_code" is null and "analysis_session_attempts"."error_message" is null and "analysis_session_attempts"."error_retryable" is null)
    or ("analysis_session_attempts"."error_code" is not null and "analysis_session_attempts"."error_message" is not null and "analysis_session_attempts"."error_retryable" is not null)
  ),
	CONSTRAINT "analysis_session_attempt_terminal_completed_at" CHECK (
    ("analysis_session_attempts"."status" in ('completed', 'failed', 'cancelled') and "analysis_session_attempts"."completed_at" is not null)
    or ("analysis_session_attempts"."status" in ('queued', 'running') and "analysis_session_attempts"."completed_at" is null)
  ),
	CONSTRAINT "analysis_session_attempt_failed_has_error" CHECK ("analysis_session_attempts"."status" <> 'failed' or "analysis_session_attempts"."error_code" is not null)
);
--> statement-breakpoint
CREATE TABLE "analysis_session_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "analysis_session_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"attempt_id" uuid,
	"sequence" integer NOT NULL,
	"type" text NOT NULL,
	"idempotency_key" text,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_session_event_sequence_positive" CHECK ("analysis_session_events"."sequence" > 0),
	CONSTRAINT "analysis_session_event_type_valid" CHECK ("analysis_session_events"."type" in ('lifecycle', 'progress', 'conversation', 'finding', 'failure')),
	CONSTRAINT "analysis_session_event_payload_type_matches" CHECK ("analysis_session_events"."payload" ->> 'type' = "analysis_session_events"."type")
);
--> statement-breakpoint
CREATE TABLE "analysis_session_findings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"evidence_references" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence_coverage" jsonb NOT NULL,
	"uncertainty" "analysis_session_uncertainty" NOT NULL,
	"relationships" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_session_finding_ordinal_positive" CHECK ("analysis_session_findings"."ordinal" > 0),
	CONSTRAINT "analysis_session_finding_content_present" CHECK (length("analysis_session_findings"."title") > 0 and length("analysis_session_findings"."summary") > 0)
);
--> statement-breakpoint
CREATE TABLE "analysis_session_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"kind" "analysis_session_source_kind" NOT NULL,
	"availability" "analysis_session_source_availability" NOT NULL,
	"connection_id" uuid,
	"source_generation" integer,
	"revision" text,
	"context_index_run_id" uuid,
	"application_index_run_id" uuid,
	"unavailable_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_session_source_generation_positive" CHECK ("analysis_session_sources"."source_generation" is null or "analysis_session_sources"."source_generation" > 0),
	CONSTRAINT "analysis_session_source_revision_valid" CHECK ("analysis_session_sources"."revision" is null or "analysis_session_sources"."revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "analysis_session_source_state_valid" CHECK (
    ("analysis_session_sources"."availability" = 'available'
      and "analysis_session_sources"."connection_id" is not null and "analysis_session_sources"."source_generation" is not null and "analysis_session_sources"."revision" is not null
      and (("analysis_session_sources"."kind" = 'context' and "analysis_session_sources"."context_index_run_id" is not null and "analysis_session_sources"."application_index_run_id" is null)
        or ("analysis_session_sources"."kind" = 'code' and "analysis_session_sources"."context_index_run_id" is null and "analysis_session_sources"."application_index_run_id" is not null))
      and "analysis_session_sources"."unavailable_reason" is null)
    or ("analysis_session_sources"."availability" = 'unavailable'
      and "analysis_session_sources"."context_index_run_id" is null and "analysis_session_sources"."application_index_run_id" is null
      and "analysis_session_sources"."unavailable_reason" is not null
      and (("analysis_session_sources"."connection_id" is null and "analysis_session_sources"."source_generation" is null and "analysis_session_sources"."revision" is null)
        or ("analysis_session_sources"."connection_id" is not null and "analysis_session_sources"."source_generation" is not null and "analysis_session_sources"."revision" is not null)))
  )
);
--> statement-breakpoint
CREATE TABLE "analysis_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requested_by_user_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"origin" jsonb NOT NULL,
	"instruction" text NOT NULL,
	"capabilities" text[] NOT NULL,
	"status" "analysis_session_lifecycle" DEFAULT 'queued' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"stale_at" timestamp with time zone,
	"cancellation_requested_at" timestamp with time zone,
	"cancellation_requested_by_user_id" uuid,
	"cancellation_reason" text,
	"error_code" text,
	"error_message" text,
	"error_retryable" boolean,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_sessions_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "analysis_session_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "analysis_session_attempt_count_nonnegative" CHECK ("analysis_sessions"."attempt_count" >= 0),
	CONSTRAINT "analysis_session_instruction_present" CHECK (length("analysis_sessions"."instruction") > 0),
	CONSTRAINT "analysis_session_capabilities_valid" CHECK (
    "analysis_sessions"."capabilities" @> ARRAY['core']::text[]
    and cardinality("analysis_sessions"."capabilities") =
      (case when 'core' = any("analysis_sessions"."capabilities") then 1 else 0 end) +
      (case when 'product' = any("analysis_sessions"."capabilities") then 1 else 0 end) +
      (case when 'design' = any("analysis_sessions"."capabilities") then 1 else 0 end) +
      (case when 'delivery' = any("analysis_sessions"."capabilities") then 1 else 0 end)
  ),
	CONSTRAINT "analysis_session_cancellation_complete" CHECK (
    ("analysis_sessions"."cancellation_requested_at" is null and "analysis_sessions"."cancellation_requested_by_user_id" is null and "analysis_sessions"."cancellation_reason" is null)
    or ("analysis_sessions"."cancellation_requested_at" is not null and "analysis_sessions"."cancellation_requested_by_user_id" is not null)
  ),
	CONSTRAINT "analysis_session_error_complete" CHECK (
    ("analysis_sessions"."error_code" is null and "analysis_sessions"."error_message" is null and "analysis_sessions"."error_retryable" is null)
    or ("analysis_sessions"."error_code" is not null and "analysis_sessions"."error_message" is not null and "analysis_sessions"."error_retryable" is not null)
  ),
	CONSTRAINT "analysis_session_terminal_completed_at" CHECK (
    ("analysis_sessions"."status" in ('completed', 'failed', 'cancelled') and "analysis_sessions"."completed_at" is not null)
    or ("analysis_sessions"."status" in ('queued', 'running') and "analysis_sessions"."completed_at" is null)
  ),
	CONSTRAINT "analysis_session_cancelled_has_request" CHECK ("analysis_sessions"."status" <> 'cancelled' or "analysis_sessions"."cancellation_requested_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "application_index_runs" ADD CONSTRAINT "application_index_run_workspace_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "context_index_runs" ADD CONSTRAINT "context_index_run_workspace_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connection_workspace_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "analysis_session_attempts" ADD CONSTRAINT "analysis_session_attempt_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_session_events" ADD CONSTRAINT "analysis_session_event_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_session_events" ADD CONSTRAINT "analysis_session_event_attempt_session_fk" FOREIGN KEY ("analysis_session_id","attempt_id") REFERENCES "public"."analysis_session_attempts"("analysis_session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_session_findings" ADD CONSTRAINT "analysis_session_finding_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_connection_workspace_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."repository_connections"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_context_run_workspace_fk" FOREIGN KEY ("workspace_id","context_index_run_id") REFERENCES "public"."context_index_runs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_application_run_workspace_fk" FOREIGN KEY ("workspace_id","application_index_run_id") REFERENCES "public"."application_index_runs"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_sessions_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_sessions_cancellation_requested_by_user_id_users_id_fk" FOREIGN KEY ("cancellation_requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_attempt_session_number_unique" ON "analysis_session_attempts" USING btree ("analysis_session_id","attempt_number");--> statement-breakpoint
CREATE INDEX "analysis_session_attempt_retry_idx" ON "analysis_session_attempts" USING btree ("status","retry_at");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_event_session_sequence_unique" ON "analysis_session_events" USING btree ("analysis_session_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_event_session_idempotency_unique" ON "analysis_session_events" USING btree ("analysis_session_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "analysis_session_event_workspace_session_sequence_idx" ON "analysis_session_events" USING btree ("workspace_id","analysis_session_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_finding_session_ordinal_unique" ON "analysis_session_findings" USING btree ("analysis_session_id","ordinal");--> statement-breakpoint
CREATE INDEX "analysis_session_finding_workspace_session_idx" ON "analysis_session_findings" USING btree ("workspace_id","analysis_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_source_session_kind_unique" ON "analysis_session_sources" USING btree ("analysis_session_id","kind");--> statement-breakpoint
CREATE INDEX "analysis_session_workspace_created_idx" ON "analysis_sessions" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "analysis_session_workspace_status_idx" ON "analysis_sessions" USING btree ("workspace_id","status");
