CREATE TYPE "public"."analysis_session_lifecycle" AS ENUM('queued', 'running', 'completed', 'failed', 'cancelled', 'waiting_for_approval');
--> statement-breakpoint
CREATE TYPE "public"."analysis_session_source_availability" AS ENUM('available', 'unavailable');
--> statement-breakpoint
CREATE TYPE "public"."analysis_session_source_kind" AS ENUM('context', 'code');
--> statement-breakpoint
CREATE TYPE "public"."analysis_session_uncertainty" AS ENUM('low', 'medium', 'high');
--> statement-breakpoint
CREATE TYPE "public"."application_index_run_status" AS ENUM('pending', 'completed', 'failed');
--> statement-breakpoint
CREATE TYPE "public"."context_index_run_status" AS ENUM('pending', 'completed', 'failed');
--> statement-breakpoint
CREATE TYPE "public"."context_publication_mode" AS ENUM('direct', 'forge_review');
--> statement-breakpoint
CREATE TYPE "public"."context_review_state" AS ENUM('open', 'approved', 'merged', 'closed', 'stale', 'unavailable');
--> statement-breakpoint
CREATE TYPE "public"."draft_status" AS ENUM('draft', 'publishing', 'reviewing', 'published', 'stale', 'conflicted', 'abandoned');
--> statement-breakpoint
CREATE TYPE "public"."git_forge_connection_status" AS ENUM('current', 'unavailable');
--> statement-breakpoint
CREATE TYPE "public"."git_forge_error_code" AS ENUM('git_forge_credential_revoked', 'git_forge_rate_limited', 'git_forge_unavailable', 'git_forge_invalid_webhook_signature', 'git_forge_invalid_webhook_payload', 'git_forge_permission_denied', 'git_forge_webhook_blocked');
--> statement-breakpoint
CREATE TYPE "public"."git_forge_webhook_delivery_status" AS ENUM('pending', 'processed', 'ignored', 'failed');
--> statement-breakpoint
CREATE TYPE "public"."repository_kind" AS ENUM('context', 'primary_application');
--> statement-breakpoint
CREATE TYPE "public"."repository_status" AS ENUM('current', 'stale', 'unavailable', 'never_synchronized');
--> statement-breakpoint
CREATE TYPE "public"."theme_preference" AS ENUM('system', 'light', 'dark');
--> statement-breakpoint
CREATE TYPE "public"."workbench_permission_mode" AS ENUM('supervised', 'full_access');
--> statement-breakpoint
CREATE TYPE "public"."workspace_import_kind" AS ENUM('code', 'stories');
--> statement-breakpoint
CREATE TYPE "public"."workspace_import_provider" AS ENUM('git', 'github', 'jira', 'gitlab');
--> statement-breakpoint
CREATE TYPE "public"."workspace_import_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');
--> statement-breakpoint
CREATE TYPE "public"."workspace_provisioning_status" AS ENUM('provisioning', 'failed', 'ready');
--> statement-breakpoint
CREATE TYPE "public"."workspace_role" AS ENUM('admin', 'product_owner', 'designer', 'engineer', 'viewer');
--> statement-breakpoint
CREATE TABLE "ai_usage_calls" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"profile_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" bigint,
	"output_tokens" bigint,
	"cost_usd" numeric,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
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
    or ("analysis_session_attempts"."status"::text in ('queued', 'running', 'waiting_for_approval') and "analysis_session_attempts"."completed_at" is null)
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
	"execution_provenance" jsonb NOT NULL,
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
	"number" integer DEFAULT 0 NOT NULL,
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
	"execution_provenance" jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_sessions_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "analysis_session_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "analysis_session_attempt_count_nonnegative" CHECK ("analysis_sessions"."attempt_count" >= 0),
	CONSTRAINT "analysis_sessions_number_positive" CHECK ("analysis_sessions"."number" > 0),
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
    or ("analysis_sessions"."status"::text in ('queued', 'running', 'waiting_for_approval') and "analysis_sessions"."completed_at" is null)
  ),
	CONSTRAINT "analysis_session_cancelled_has_request" CHECK ("analysis_sessions"."status" <> 'cancelled' or "analysis_sessions"."cancellation_requested_at" is not null)
);
--> statement-breakpoint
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
	CONSTRAINT "application_index_run_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "application_index_run_revision_valid" CHECK ("application_index_runs"."revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "application_index_run_attempts_nonnegative" CHECK ("application_index_runs"."attempts" >= 0),
	CONSTRAINT "application_index_run_source_generation_positive" CHECK ("application_index_runs"."source_generation" > 0),
	CONSTRAINT "application_index_run_counts_nonnegative" CHECK ("application_index_runs"."file_count" >= 0 and "application_index_runs"."symbol_count" >= 0),
	CONSTRAINT "application_index_run_completed_coverage_present" CHECK ("application_index_runs"."status" <> 'completed' or "application_index_runs"."coverage" is not null)
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid,
	"actor_id" uuid,
	"impersonator_id" uuid,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"request_id" text NOT NULL,
	"outcome" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_review_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"file_path" text NOT NULL,
	"start_line" integer NOT NULL,
	"end_line" integer NOT NULL,
	"severity" text NOT NULL,
	"verifiers_confirmed" integer DEFAULT 1 NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"decision" text DEFAULT 'open' NOT NULL,
	"decision_note" text,
	"decided_by_user_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_review_finding_lines_valid" CHECK ("code_review_findings"."start_line" > 0 and "code_review_findings"."end_line" >= "code_review_findings"."start_line" and "code_review_findings"."verifiers_confirmed" >= 0),
	CONSTRAINT "code_review_finding_severity_decision_valid" CHECK ("code_review_findings"."severity" in ('low', 'medium', 'high', 'critical') and "code_review_findings"."decision" in ('open', 'fixed', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "code_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid,
	"mode" text DEFAULT 'human' NOT NULL,
	"base_revision" text NOT NULL,
	"head_revision" text NOT NULL,
	"pull_request_number" integer,
	"merge_advice" text NOT NULL,
	"summary" text NOT NULL,
	"model" text NOT NULL,
	"verifier_model" text,
	"status" text DEFAULT 'completed' NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "code_review_mode_valid" CHECK ("code_reviews"."mode" in ('human', 'agent') and "code_reviews"."status" in ('completed', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "command_access_policies" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"destinations" text[] NOT NULL,
	"secret_names" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "command_executions" (
	"workbench_dispatched_at" timestamp with time zone,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"policy_decision_id" uuid NOT NULL,
	"policy_outcome" text NOT NULL,
	"review_id" uuid,
	"operation_id" uuid NOT NULL,
	"command_digest" text NOT NULL,
	"signed_body_digest" text,
	"cancellation_operation_id" uuid,
	"stale" boolean DEFAULT false NOT NULL,
	"result" jsonb,
	"state" text DEFAULT 'queued' NOT NULL,
	"applied_limits" jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_executions_command_id_unique" UNIQUE("command_id"),
	CONSTRAINT "command_executions_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "command_executions_cancellation_operation_id_unique" UNIQUE("cancellation_operation_id"),
	CONSTRAINT "command_execution_workspace_operation_unique" UNIQUE("workspace_id","operation_id"),
	CONSTRAINT "command_execution_terminal_state" CHECK (("command_executions"."state" in ('queued', 'running') and "command_executions"."completed_at" is null) or ("command_executions"."state" in ('completed', 'failed', 'timed_out', 'cancelled') and "command_executions"."completed_at" is not null)),
	CONSTRAINT "command_execution_review_required" CHECK (("command_executions"."policy_outcome" = 'allow' and "command_executions"."review_id" is null) or ("command_executions"."policy_outcome" = 'approval_required' and "command_executions"."review_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "command_policy_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"command_id" uuid NOT NULL,
	"command_digest" text NOT NULL,
	"policy_version" text NOT NULL,
	"rule_id" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"limits" jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_policy_decisions_command_id_unique" UNIQUE("command_id"),
	CONSTRAINT "command_decision_identity_unique" UNIQUE("command_id","command_digest","id"),
	CONSTRAINT "command_decision_execution_authority_unique" UNIQUE("id","outcome"),
	CONSTRAINT "command_decision_expiry_valid" CHECK (("command_policy_decisions"."outcome" = 'approval_required' and "command_policy_decisions"."expires_at" is not null and "command_policy_decisions"."expires_at" = "command_policy_decisions"."created_at" + interval '15 minutes') or ("command_policy_decisions"."outcome" in ('allow', 'deny') and "command_policy_decisions"."expires_at" is null))
);
--> statement-breakpoint
CREATE TABLE "command_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"requested_by_user_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"agent_event_identity" text NOT NULL,
	"requested_destination" text,
	"requested_secret_name" text,
	"workbench_capture" jsonb,
	"request" jsonb NOT NULL,
	"digest" text NOT NULL,
	"pinned_input_digest" text NOT NULL,
	"status" text NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_request_identity_unique" UNIQUE("workspace_id","analysis_session_id","attempt_id","id"),
	CONSTRAINT "command_request_digest_unique" UNIQUE("id","digest"),
	CONSTRAINT "command_request_attempt_generation_unique" UNIQUE("attempt_id","generation"),
	CONSTRAINT "command_request_agent_event_unique" UNIQUE("attempt_id","agent_event_identity"),
	CONSTRAINT "command_request_generation_positive" CHECK ("command_requests"."generation" > 0),
	CONSTRAINT "command_request_digest_valid" CHECK ("command_requests"."digest" ~ '^[0-9a-f]{64}$' and "command_requests"."pinned_input_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "command_request_terminal_state" CHECK (("command_requests"."status" in ('waiting_for_approval', 'execution_queued', 'running') and "command_requests"."completed_at" is null) or ("command_requests"."status" in ('policy_denied', 'review_denied', 'review_expired', 'stale', 'completed', 'failed', 'timed_out', 'cancelled') and "command_requests"."completed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "command_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"command_id" uuid NOT NULL,
	"policy_decision_id" uuid NOT NULL,
	"command_digest" text NOT NULL,
	"reviewer_user_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"note" text,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"consuming_operation_id" uuid,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "command_reviews_command_id_unique" UNIQUE("command_id"),
	CONSTRAINT "command_reviews_consuming_operation_id_unique" UNIQUE("consuming_operation_id"),
	CONSTRAINT "command_review_identity_unique" UNIQUE("command_id","command_digest","policy_decision_id","id","consuming_operation_id"),
	CONSTRAINT "command_review_outcome_valid" CHECK ("command_reviews"."outcome" in ('approved', 'denied')),
	CONSTRAINT "command_review_note_bounded" CHECK ("command_reviews"."note" is null or length("command_reviews"."note") <= 1000),
	CONSTRAINT "command_review_consumption_complete" CHECK (("command_reviews"."consuming_operation_id" is null and "command_reviews"."consumed_at" is null) or ("command_reviews"."outcome" = 'approved' and "command_reviews"."consuming_operation_id" is not null and "command_reviews"."consumed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "command_source_deliveries" (
	"request_operation_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"execution_operation_id" uuid NOT NULL,
	"descriptor_digest" text NOT NULL,
	"body_digest" text NOT NULL,
	"action" text NOT NULL,
	"state" text DEFAULT 'in_flight' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_source_delivery_digest_valid" CHECK ("command_source_deliveries"."body_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "command_source_delivery_action_valid" CHECK ("command_source_deliveries"."action" in ('prepare', 'fail') and "command_source_deliveries"."state" in ('in_flight', 'prepared', 'retryable_failure', 'rejected') and "command_source_deliveries"."request_operation_id" <> "command_source_deliveries"."execution_operation_id")
);
--> statement-breakpoint
CREATE TABLE "command_source_targets" (
	"execution_operation_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"descriptor" jsonb NOT NULL,
	"descriptor_digest" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"attempt_limit" integer DEFAULT 3 NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_delivery_id" uuid,
	"failure_operation_id" uuid,
	"receipt" jsonb,
	"reconciliation" text DEFAULT 'pending' NOT NULL,
	"runtime_state" text DEFAULT 'unknown' NOT NULL,
	"source_cleanup" text DEFAULT 'pending' NOT NULL,
	"reconcile_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reconcile_lease_until" timestamp with time zone,
	"reconcile_generation" integer DEFAULT 0 NOT NULL,
	"reconciliation_attempts" integer DEFAULT 0 NOT NULL,
	"cleanup_attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_source_targets_failure_operation_id_unique" UNIQUE("failure_operation_id"),
	CONSTRAINT "command_source_target_ownership_unique" UNIQUE("workspace_id","execution_operation_id","descriptor_digest"),
	CONSTRAINT "command_source_target_digest_valid" CHECK ("command_source_targets"."descriptor_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "command_source_target_budget_valid" CHECK ("command_source_targets"."attempts" >= 0 and "command_source_targets"."attempts" <= "command_source_targets"."attempt_limit" and "command_source_targets"."attempt_limit" = 3 and "command_source_targets"."deadline_at" = "command_source_targets"."created_at" + interval '15 minutes'),
	CONSTRAINT "command_source_target_state_valid" CHECK ("command_source_targets"."state" in ('pending', 'preparing', 'prepared', 'failed') and (("command_source_targets"."state" = 'failed') = ("command_source_targets"."reason" is not null and "command_source_targets"."failure_operation_id" is not null)) and (("command_source_targets"."state" = 'prepared') = ("command_source_targets"."receipt" is not null))),
	CONSTRAINT "command_source_target_cleanup_valid" CHECK ("command_source_targets"."source_cleanup" in ('pending', 'completed', 'failed') and "command_source_targets"."reconciliation" in ('pending', 'completed') and "command_source_targets"."runtime_state" in ('unknown', 'existing', 'not_started') and "command_source_targets"."cleanup_attempts" >= 0 and "command_source_targets"."reconciliation_attempts" >= 0 and "command_source_targets"."reconcile_generation" >= 0)
);
--> statement-breakpoint
CREATE TABLE "context_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer DEFAULT 0 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"path" text NOT NULL,
	"base_revision" text NOT NULL,
	"base_generation" integer DEFAULT 1 NOT NULL,
	"base_content" text,
	"artifact" jsonb NOT NULL,
	"rendered_markdown" text NOT NULL,
	"conflict_revision" text,
	"conflict_content" text,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "draft_status" DEFAULT 'draft' NOT NULL,
	"publication_operation_id" uuid,
	"publish_requested_at" timestamp with time zone,
	"branch" text,
	"published_revision" text,
	"published_markdown" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_drafts_publication_operation_id_unique" UNIQUE("publication_operation_id"),
	CONSTRAINT "context_drafts_number_positive" CHECK ("context_drafts"."number" > 0)
);
--> statement-breakpoint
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
	CONSTRAINT "context_index_run_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "context_index_run_revision_valid" CHECK ("context_index_runs"."revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_index_run_attempts_nonnegative" CHECK ("context_index_runs"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "context_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"git_forge_connection_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"target_branch" text NOT NULL,
	"target_revision" text NOT NULL,
	"head_branch" text NOT NULL,
	"head_revision" text,
	"external_pull_request_id" bigint,
	"pull_request_number" integer,
	"pull_request_url" text,
	"state" "context_review_state" DEFAULT 'open' NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"merged_revision" text,
	"merged_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"source_updated_at" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"error_details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_reviews_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "context_review_generation_positive" CHECK ("context_reviews"."generation" > 0),
	CONSTRAINT "context_review_target_revision_valid" CHECK ("context_reviews"."target_revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_review_head_revision_valid" CHECK ("context_reviews"."head_revision" is null or "context_reviews"."head_revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_review_merged_revision_valid" CHECK ("context_reviews"."merged_revision" is null or "context_reviews"."merged_revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_review_pull_request_complete" CHECK (
    ("context_reviews"."external_pull_request_id" is null and "context_reviews"."pull_request_number" is null and "context_reviews"."pull_request_url" is null)
    or ("context_reviews"."external_pull_request_id" > 0 and "context_reviews"."pull_request_number" > 0 and "context_reviews"."pull_request_url" is not null)
  ),
	CONSTRAINT "context_review_approval_complete" CHECK (
    ("context_reviews"."approved_by" is null and "context_reviews"."approved_at" is null)
    or ("context_reviews"."approved_by" is not null and "context_reviews"."approved_at" is not null)
  ),
	CONSTRAINT "context_review_merge_complete" CHECK (
    ("context_reviews"."merged_revision" is null and "context_reviews"."merged_at" is null)
    or ("context_reviews"."merged_revision" is not null and "context_reviews"."merged_at" is not null)
  ),
	CONSTRAINT "context_review_error_complete" CHECK (
    ("context_reviews"."error_code" is null and "context_reviews"."error_message" is null)
    or ("context_reviews"."error_code" is not null and "context_reviews"."error_message" is not null)
  )
);
--> statement-breakpoint
CREATE TABLE "delivery_issue_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"source_generation" integer NOT NULL,
	"repository" text NOT NULL,
	"revision" text NOT NULL,
	"tag" text,
	"issue_url" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "draft_ai_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"draft_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"report" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_forge_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text DEFAULT 'forgejo' NOT NULL,
	"base_url" text NOT NULL,
	"api_token_encrypted" text NOT NULL,
	"webhook_secret_encrypted" text NOT NULL,
	"webhook_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"account_id" bigint NOT NULL,
	"account_username" text NOT NULL,
	"managed" boolean DEFAULT false NOT NULL,
	"status" "git_forge_connection_status" DEFAULT 'current' NOT NULL,
	"error_code" "git_forge_error_code",
	"generation" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "git_forge_connections_webhook_id_unique" UNIQUE("webhook_id"),
	CONSTRAINT "git_forge_connection_provider_valid" CHECK ("git_forge_connections"."provider" in ('forgejo', 'gitlab')),
	CONSTRAINT "git_forge_connection_account_id_positive" CHECK ("git_forge_connections"."account_id" > 0),
	CONSTRAINT "git_forge_connection_generation_positive" CHECK ("git_forge_connections"."generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "git_forge_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"event_kind" text,
	"raw_body" text NOT NULL,
	"checksum" text NOT NULL,
	"repository_id" text,
	"ref" text,
	"before_revision" text,
	"after_revision" text,
	"status" "git_forge_webhook_delivery_status" DEFAULT 'pending' NOT NULL,
	"error_code" "git_forge_error_code",
	"attempts" integer DEFAULT 0 NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "git_forge_webhook_delivery_attempts_nonnegative" CHECK ("git_forge_webhook_deliveries"."attempts" >= 0),
	CONSTRAINT "git_forge_webhook_delivery_checksum_valid" CHECK ("git_forge_webhook_deliveries"."checksum" ~ '^[0-9a-f]{64}$')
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
CREATE TABLE "interactive_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer DEFAULT 0 NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"agent_profile_id" uuid NOT NULL,
	"model_override" text,
	"schedule_id" uuid,
	"schedule_run_id" uuid,
	"parent_thread_id" uuid,
	"client_request_id" text,
	"title" text NOT NULL,
	"story_artifact_id" text,
	"story_path" text,
	"branch" text NOT NULL,
	"base_branch" text DEFAULT 'main' NOT NULL,
	"base_revision" text,
	"worktree_path" text NOT NULL,
	"storage_path" text NOT NULL,
	"pull_request_number" integer,
	"pull_request_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"permission_mode" "workbench_permission_mode" DEFAULT 'supervised' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interactive_threads_number_positive" CHECK ("interactive_threads"."number" > 0)
);
--> statement-breakpoint
CREATE TABLE "job_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"queue" text NOT NULL,
	"payload" jsonb NOT NULL,
	"dispatched_at" timestamp with time zone,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_attempts" (
	"key" text PRIMARY KEY NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"blocked_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "mcp_token_hash_valid" CHECK ("mcp_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "oidc_identities" (
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "oidc_identities_issuer_subject_pk" PRIMARY KEY("issuer","subject")
);
--> statement-breakpoint
CREATE TABLE "oidc_login_attempts" (
	"cookie_hash" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"nonce" text NOT NULL,
	"verifier" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oidc_providers" (
	"singleton" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"issuer" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_encrypted" text NOT NULL,
	"auto_provision_users" boolean DEFAULT true NOT NULL,
	"allowed_email_domains" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oidc_provider_singleton" CHECK ("oidc_providers"."singleton" = 1)
);
--> statement-breakpoint
CREATE TABLE "penpot_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"base_url" text NOT NULL,
	"api_token_encrypted" text NOT NULL,
	"account_id" uuid NOT NULL,
	"account_name" text NOT NULL,
	"source_generation" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'current' NOT NULL,
	"error_code" text,
	"generation" integer DEFAULT 1 NOT NULL,
	"webhook_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"webhook_secret_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_connections_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "penpot_connections_webhook_id_unique" UNIQUE("webhook_id"),
	CONSTRAINT "penpot_connection_generation_positive" CHECK ("penpot_connections"."generation" > 0),
	CONSTRAINT "penpot_connection_source_generation_positive" CHECK ("penpot_connections"."source_generation" > 0),
	CONSTRAINT "penpot_connection_status_valid" CHECK ("penpot_connections"."status" in ('current', 'unavailable')),
	CONSTRAINT "penpot_connection_webhook_hash_valid" CHECK ("penpot_connections"."webhook_secret_hash" is null or "penpot_connections"."webhook_secret_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "penpot_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"source_generation" integer NOT NULL,
	"source_revision" text NOT NULL,
	"external_snapshot_id" uuid,
	"checksum" text NOT NULL,
	"source_url" text NOT NULL,
	"source_modified_at" timestamp with time zone NOT NULL,
	"objects" jsonb NOT NULL,
	"document_key" text NOT NULL,
	"document_checksum" text NOT NULL,
	"document_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_snapshot_revision_unique" UNIQUE("source_id","source_generation","source_revision"),
	CONSTRAINT "penpot_snapshot_external_id_unique" UNIQUE("source_id","source_generation","external_snapshot_id"),
	CONSTRAINT "penpot_snapshot_source_id_unique" UNIQUE("source_id","id"),
	CONSTRAINT "penpot_snapshot_checksum_valid" CHECK ("penpot_snapshots"."checksum" ~ '^[0-9a-f]{64}$' and "penpot_snapshots"."document_checksum" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "penpot_snapshot_document_bytes_positive" CHECK ("penpot_snapshots"."document_bytes" > 0),
	CONSTRAINT "penpot_snapshot_generation_positive" CHECK ("penpot_snapshots"."source_generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "penpot_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'stale' NOT NULL,
	"error_code" text,
	"source_url" text,
	"current_snapshot_id" uuid,
	"generation" integer DEFAULT 1 NOT NULL,
	"synchronized_generation" integer,
	"lease_id" uuid,
	"lease_expires_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"synchronized_at" timestamp with time zone,
	"next_poll_at" timestamp with time zone DEFAULT now() + interval '5 minutes' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_source_file_unique" UNIQUE("connection_id","file_id"),
	CONSTRAINT "penpot_source_generation_positive" CHECK ("penpot_sources"."generation" > 0),
	CONSTRAINT "penpot_source_attempts_nonnegative" CHECK ("penpot_sources"."attempts" >= 0),
	CONSTRAINT "penpot_source_status_valid" CHECK ("penpot_sources"."status" in ('current', 'stale', 'unavailable', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "penpot_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"connection_generation" integer NOT NULL,
	"checksum" text NOT NULL,
	"raw_body" text NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_webhook_checksum_unique" UNIQUE("connection_id","connection_generation","checksum"),
	CONSTRAINT "penpot_webhook_checksum_valid" CHECK ("penpot_webhook_deliveries"."checksum" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "pi_durable_operations" (
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"request_hash" text NOT NULL,
	"version" integer NOT NULL,
	"checkpoint" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pi_durable_operation_version_nonnegative" CHECK ("pi_durable_operations"."version" >= 0),
	CONSTRAINT "pi_durable_operation_request_hash_valid" CHECK ("pi_durable_operations"."request_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "proposal_review_inputs" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"draft_id" uuid NOT NULL,
	"instruction" text NOT NULL,
	"evidence" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repository_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"git_forge_connection_id" uuid,
	"external_repository_id" bigint,
	"full_name" text,
	"default_branch" text,
	"kind" "repository_kind" NOT NULL,
	"managed" boolean DEFAULT false NOT NULL,
	"url" text,
	"ref" text,
	"credential_encrypted" text,
	"pending_url" text,
	"pending_ref" text,
	"pending_credential_encrypted" text,
	"pending_git_forge_connection_id" uuid,
	"pending_external_repository_id" bigint,
	"pending_full_name" text,
	"pending_default_branch" text,
	"pending_source_generation" integer,
	"generation" integer DEFAULT 1 NOT NULL,
	"source_generation" integer DEFAULT 1 NOT NULL,
	"status" "repository_status" DEFAULT 'never_synchronized' NOT NULL,
	"current_revision" text,
	"source_timestamp" timestamp with time zone,
	"synchronized_at" timestamp with time zone,
	"error_code" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_connection_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "repository_connection_git_forge_metadata_complete" CHECK (
    "repository_connections"."git_forge_connection_id" is null
    or ("repository_connections"."external_repository_id" is not null and "repository_connections"."external_repository_id" > 0 and "repository_connections"."full_name" is not null and "repository_connections"."default_branch" is not null)
  ),
	CONSTRAINT "repository_connection_source_generation_positive" CHECK ("repository_connections"."source_generation" > 0),
	CONSTRAINT "repository_connection_pending_source_generation_positive" CHECK ("repository_connections"."pending_source_generation" is null or "repository_connections"."pending_source_generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "repository_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"revision" text NOT NULL,
	"url" text NOT NULL,
	"ref" text NOT NULL,
	"source_generation" integer DEFAULT 1 NOT NULL,
	"source_timestamp" timestamp with time zone NOT NULL,
	"synchronized_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_revision_source_generation_positive" CHECK ("repository_revisions"."source_generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "session_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "session_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"type" text NOT NULL,
	"operation_key" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"impersonator_id" uuid,
	"original_session_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "story_design_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"story_artifact_id" text NOT NULL,
	"artifact_revision" text,
	"penpot_source_id" uuid NOT NULL,
	"penpot_object_id" text NOT NULL,
	"object_kind" text NOT NULL,
	"object_name" text NOT NULL,
	"source_url" text NOT NULL,
	"pinned_snapshot_id" uuid,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_penpot_accounts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"base_url" text NOT NULL,
	"penpot_profile_id" text,
	"penpot_email" text NOT NULL,
	"penpot_fullname" text NOT NULL,
	"credential_encrypted" text,
	"status" text DEFAULT 'active' NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text,
	"is_administrator" boolean DEFAULT false NOT NULL,
	"theme_preference" "theme_preference" DEFAULT 'system' NOT NULL,
	"theme_config" jsonb DEFAULT '{"lightThemeId":"default","darkThemeId":"default","customThemes":[]}'::jsonb NOT NULL,
	"avatar_data_url" text,
	"deactivated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workbench_command_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"executable" text NOT NULL,
	"command_prefix" jsonb NOT NULL,
	"match_key" text NOT NULL,
	"command_pattern" text NOT NULL,
	"granted_by_user_id" uuid NOT NULL,
	"source_command_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" uuid
);
--> statement-breakpoint
CREATE TABLE "workspace_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_access_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "workspace_access_token_hash_valid" CHECK ("workspace_access_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "workspace_access_token_scopes_non_empty" CHECK (cardinality("workspace_access_tokens"."scopes") > 0)
);
--> statement-breakpoint
CREATE TABLE "workspace_agent_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" uuid,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"base_url" text,
	"encrypted_credential" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"allowed_capabilities" jsonb DEFAULT '["core"]'::jsonb NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_agent_profile_scope_owner_valid" CHECK (("workspace_agent_profiles"."scope" = 'workspace_bot' and "workspace_agent_profiles"."owner_user_id" is null) or ("workspace_agent_profiles"."scope" = 'user_agent' and "workspace_agent_profiles"."owner_user_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "workspace_agent_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"instructions" text NOT NULL,
	"use_cases" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"source" text,
	"source_type" text,
	"skill_path" text,
	"computed_hash" text,
	"synced_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "workspace_import_kind" NOT NULL,
	"provider" "workspace_import_provider" NOT NULL,
	"status" "workspace_import_status" DEFAULT 'queued' NOT NULL,
	"stage" text DEFAULT 'queued' NOT NULL,
	"source_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary" jsonb,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_code" text,
	"error_message" text,
	"created_by_user_id" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"cancel_requested_at" timestamp with time zone,
	"credential_encrypted" text,
	"credential_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_memberships" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "workspace_role" NOT NULL,
	"ai_validation_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"prompt_key" text NOT NULL,
	"content" text NOT NULL,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_provisioning" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"operation_id" uuid NOT NULL,
	"requested_by_user_id" uuid,
	"status" "workspace_provisioning_status" DEFAULT 'provisioning' NOT NULL,
	"step" text DEFAULT 'starting' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"retry_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_provisioning_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "workspace_provisioning_attempts_nonnegative" CHECK ("workspace_provisioning"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "workspace_schedule_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"schedule_id" uuid NOT NULL,
	"thread_id" uuid,
	"trigger_source" text NOT NULL,
	"triggered_by_user_id" uuid,
	"scheduled_for" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"status_reason" text,
	"worktree_cleaned" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prompt" text NOT NULL,
	"trigger_kind" text NOT NULL,
	"cron_expression" text,
	"run_at" timestamp with time zone,
	"timezone" text NOT NULL,
	"agent_profile_id" uuid,
	"model_override" text,
	"base_branch" text,
	"status" text DEFAULT 'active' NOT NULL,
	"pause_reason" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"updated_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"capabilities" text[] DEFAULT ARRAY['core']::text[] NOT NULL,
	"context_publication_mode" "context_publication_mode" DEFAULT 'direct' NOT NULL,
	"workbench_permission_mode" "workbench_permission_mode" DEFAULT 'supervised' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_slug_unique" UNIQUE("slug"),
	CONSTRAINT "workspace_capabilities_valid" CHECK (
    "workspaces"."capabilities" @> ARRAY['core']::text[]
    and cardinality("workspaces"."capabilities") =
      (case when 'core' = any("workspaces"."capabilities") then 1 else 0 end) +
      (case when 'product' = any("workspaces"."capabilities") then 1 else 0 end) +
      (case when 'design' = any("workspaces"."capabilities") then 1 else 0 end) +
      (case when 'delivery' = any("workspaces"."capabilities") then 1 else 0 end)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_attempt_session_number_unique" ON "analysis_session_attempts" USING btree ("analysis_session_id","attempt_number");
--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_event_session_sequence_unique" ON "analysis_session_events" USING btree ("analysis_session_id","sequence");
--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_event_session_idempotency_unique" ON "analysis_session_events" USING btree ("analysis_session_id","idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_finding_session_ordinal_unique" ON "analysis_session_findings" USING btree ("analysis_session_id","ordinal");
--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_session_source_session_kind_unique" ON "analysis_session_sources" USING btree ("analysis_session_id","kind");
--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_sessions_workspace_number_unique" ON "analysis_sessions" USING btree ("workspace_id","number");
--> statement-breakpoint
CREATE UNIQUE INDEX "application_index_run_source_revision_completed_unique" ON "application_index_runs" USING btree ("connection_id","revision","source_generation") WHERE "application_index_runs"."status" = 'completed';
--> statement-breakpoint
CREATE UNIQUE INDEX "application_index_run_workspace_current_unique" ON "application_index_runs" USING btree ("workspace_id") WHERE "application_index_runs"."current" = true;
--> statement-breakpoint
CREATE UNIQUE INDEX "command_request_one_active_per_attempt" ON "command_requests" USING btree ("attempt_id") WHERE "command_requests"."status" in ('waiting_for_approval', 'execution_queued', 'running');
--> statement-breakpoint
CREATE UNIQUE INDEX "context_drafts_workspace_number_unique" ON "context_drafts" USING btree ("workspace_id","number");
--> statement-breakpoint
CREATE UNIQUE INDEX "context_index_run_connection_revision_completed_unique" ON "context_index_runs" USING btree ("connection_id","revision") WHERE "context_index_runs"."status" = 'completed';
--> statement-breakpoint
CREATE UNIQUE INDEX "context_index_run_workspace_current_unique" ON "context_index_runs" USING btree ("workspace_id") WHERE "context_index_runs"."current" = true;
--> statement-breakpoint
CREATE UNIQUE INDEX "context_review_draft_generation_unique" ON "context_reviews" USING btree ("draft_id","generation");
--> statement-breakpoint
CREATE UNIQUE INDEX "context_review_pull_request_unique" ON "context_reviews" USING btree ("git_forge_connection_id","external_pull_request_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_issue_revision_unique" ON "delivery_issue_links" USING btree ("workspace_id","connection_id","source_generation","revision","issue_url");
--> statement-breakpoint
CREATE UNIQUE INDEX "git_forge_connection_workspace_managed_unique" ON "git_forge_connections" USING btree ("workspace_id","managed");
--> statement-breakpoint
CREATE UNIQUE INDEX "git_forge_webhook_delivery_connection_delivery_unique" ON "git_forge_webhook_deliveries" USING btree ("connection_id","delivery_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_application_file_run_path_unique" ON "indexed_application_files" USING btree ("run_id","path");
--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_artifact_run_path_unique" ON "indexed_context_artifacts" USING btree ("run_id","path");
--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_artifact_run_id_unique" ON "indexed_context_artifacts" USING btree ("run_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_link_run_key_unique" ON "indexed_context_links" USING btree ("run_id","key");
--> statement-breakpoint
CREATE UNIQUE INDEX "indexed_context_relationship_run_key_unique" ON "indexed_context_relationships" USING btree ("run_id","key");
--> statement-breakpoint
CREATE UNIQUE INDEX "interactive_threads_workspace_number_unique" ON "interactive_threads" USING btree ("workspace_id","number");
--> statement-breakpoint
CREATE UNIQUE INDEX "interactive_thread_workspace_client_request_uidx" ON "interactive_threads" USING btree ("workspace_id","client_request_id") WHERE "interactive_threads"."client_request_id" is not null;
--> statement-breakpoint
CREATE UNIQUE INDEX "repository_connection_workspace_kind_unique" ON "repository_connections" USING btree ("workspace_id","kind");
--> statement-breakpoint
CREATE UNIQUE INDEX "repository_revision_operation_unique" ON "repository_revisions" USING btree ("operation_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "events_operation_key_unique" ON "session_events" USING btree ("operation_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "story_design_link_unique" ON "story_design_links" USING btree ("workspace_id","story_artifact_id","penpot_source_id","penpot_object_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree (lower("email"));
--> statement-breakpoint
CREATE UNIQUE INDEX "workbench_command_grants_active_match_uidx" ON "workbench_command_grants" USING btree ("thread_id","match_key") WHERE "workbench_command_grants"."revoked_at" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_imports_active_kind_unique" ON "workspace_imports" USING btree ("workspace_id","kind") WHERE "workspace_imports"."status" in ('queued', 'running');
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_membership_unique" ON "workspace_memberships" USING btree ("workspace_id","user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_prompts_workspace_key_unique" ON "workspace_prompts" USING btree ("workspace_id","prompt_key");
--> statement-breakpoint
ALTER TABLE "ai_usage_calls" ADD CONSTRAINT "ai_usage_calls_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_attempts" ADD CONSTRAINT "analysis_session_attempt_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_events" ADD CONSTRAINT "analysis_session_event_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_events" ADD CONSTRAINT "analysis_session_event_attempt_session_fk" FOREIGN KEY ("analysis_session_id","attempt_id") REFERENCES "public"."analysis_session_attempts"("analysis_session_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_findings" ADD CONSTRAINT "analysis_session_finding_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_connection_workspace_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."repository_connections"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_context_run_workspace_fk" FOREIGN KEY ("workspace_id","context_index_run_id") REFERENCES "public"."context_index_runs"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_session_sources" ADD CONSTRAINT "analysis_session_source_application_run_workspace_fk" FOREIGN KEY ("workspace_id","application_index_run_id") REFERENCES "public"."application_index_runs"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_sessions_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_sessions_cancellation_requested_by_user_id_users_id_fk" FOREIGN KEY ("cancellation_requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "application_index_runs" ADD CONSTRAINT "application_index_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "application_index_runs" ADD CONSTRAINT "application_index_runs_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_impersonator_id_users_id_fk" FOREIGN KEY ("impersonator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_findings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_findings_review_id_code_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."code_reviews"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "code_review_findings" ADD CONSTRAINT "code_review_findings_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "code_reviews" ADD CONSTRAINT "code_reviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "code_reviews" ADD CONSTRAINT "code_reviews_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "code_reviews" ADD CONSTRAINT "code_review_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_access_policies" ADD CONSTRAINT "command_access_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_request_fk" FOREIGN KEY ("workspace_id","analysis_session_id","attempt_id","command_id") REFERENCES "public"."command_requests"("workspace_id","analysis_session_id","attempt_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_decision_fk" FOREIGN KEY ("command_id","command_digest","policy_decision_id") REFERENCES "public"."command_policy_decisions"("command_id","command_digest","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_authority_fk" FOREIGN KEY ("policy_decision_id","policy_outcome") REFERENCES "public"."command_policy_decisions"("id","outcome") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_consumed_review_fk" FOREIGN KEY ("command_id","command_digest","policy_decision_id","review_id","operation_id") REFERENCES "public"."command_reviews"("command_id","command_digest","policy_decision_id","id","consuming_operation_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_policy_decisions" ADD CONSTRAINT "command_decision_request_fk" FOREIGN KEY ("command_id","command_digest") REFERENCES "public"."command_requests"("id","digest") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_requests" ADD CONSTRAINT "command_requests_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_requests" ADD CONSTRAINT "command_request_session_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_requests" ADD CONSTRAINT "command_request_attempt_fk" FOREIGN KEY ("analysis_session_id","attempt_id") REFERENCES "public"."analysis_session_attempts"("analysis_session_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_reviews" ADD CONSTRAINT "command_reviews_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_reviews" ADD CONSTRAINT "command_review_decision_fk" FOREIGN KEY ("command_id","command_digest","policy_decision_id") REFERENCES "public"."command_policy_decisions"("command_id","command_digest","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_source_deliveries" ADD CONSTRAINT "command_source_delivery_target_fk" FOREIGN KEY ("workspace_id","execution_operation_id","descriptor_digest") REFERENCES "public"."command_source_targets"("workspace_id","execution_operation_id","descriptor_digest") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "command_source_targets" ADD CONSTRAINT "command_source_target_execution_fk" FOREIGN KEY ("workspace_id","execution_operation_id") REFERENCES "public"."command_executions"("workspace_id","operation_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_index_runs" ADD CONSTRAINT "context_index_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_index_runs" ADD CONSTRAINT "context_index_runs_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_draft_id_context_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."context_drafts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_git_forge_connection_id_git_forge_connections_id_fk" FOREIGN KEY ("git_forge_connection_id") REFERENCES "public"."git_forge_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_issue_links" ADD CONSTRAINT "delivery_issue_links_workspace_id_connection_id_repository_connections_workspace_id_id_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."repository_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "draft_ai_reviews" ADD CONSTRAINT "draft_ai_reviews_draft_id_context_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."context_drafts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "git_forge_connections" ADD CONSTRAINT "git_forge_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "git_forge_webhook_deliveries" ADD CONSTRAINT "git_forge_webhook_deliveries_connection_id_git_forge_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."git_forge_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_application_files" ADD CONSTRAINT "indexed_application_files_run_id_application_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."application_index_runs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_application_symbols" ADD CONSTRAINT "indexed_application_symbols_run_id_application_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."application_index_runs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_application_symbols" ADD CONSTRAINT "indexed_application_symbol_file_run_fk" FOREIGN KEY ("run_id","file_id") REFERENCES "public"."indexed_application_files"("run_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_context_artifacts" ADD CONSTRAINT "indexed_context_artifacts_run_id_context_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."context_index_runs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_context_links" ADD CONSTRAINT "indexed_context_links_run_id_context_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."context_index_runs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_context_links" ADD CONSTRAINT "indexed_context_link_source_run_fk" FOREIGN KEY ("run_id","source_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_context_links" ADD CONSTRAINT "indexed_context_link_target_run_fk" FOREIGN KEY ("run_id","resolved_target_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_context_relationships" ADD CONSTRAINT "indexed_context_relationships_run_id_context_index_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."context_index_runs"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_context_relationships" ADD CONSTRAINT "indexed_context_relationship_source_run_fk" FOREIGN KEY ("run_id","source_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "indexed_context_relationships" ADD CONSTRAINT "indexed_context_relationship_target_run_fk" FOREIGN KEY ("run_id","resolved_target_artifact_id") REFERENCES "public"."indexed_context_artifacts"("run_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_agent_profile_id_workspace_agent_profiles_id_fk" FOREIGN KEY ("agent_profile_id") REFERENCES "public"."workspace_agent_profiles"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_schedule_id_workspace_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."workspace_schedules"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_parent_thread_id_interactive_threads_id_fk" FOREIGN KEY ("parent_thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "oidc_identities" ADD CONSTRAINT "oidc_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "penpot_connections" ADD CONSTRAINT "penpot_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "penpot_snapshots" ADD CONSTRAINT "penpot_snapshots_source_id_penpot_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."penpot_sources"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "penpot_sources" ADD CONSTRAINT "penpot_sources_connection_id_penpot_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."penpot_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "penpot_sources" ADD CONSTRAINT "penpot_source_current_snapshot_fk" FOREIGN KEY ("id","current_snapshot_id") REFERENCES "public"."penpot_snapshots"("source_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "penpot_webhook_deliveries" ADD CONSTRAINT "penpot_webhook_deliveries_connection_id_penpot_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."penpot_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pi_durable_operations" ADD CONSTRAINT "pi_durable_operation_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "proposal_review_inputs" ADD CONSTRAINT "proposal_review_inputs_session_id_analysis_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."analysis_sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "proposal_review_inputs" ADD CONSTRAINT "proposal_review_inputs_draft_id_context_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."context_drafts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connections_git_forge_connection_id_git_forge_connections_id_fk" FOREIGN KEY ("git_forge_connection_id") REFERENCES "public"."git_forge_connections"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connections_pending_git_forge_connection_id_git_forge_connections_id_fk" FOREIGN KEY ("pending_git_forge_connection_id") REFERENCES "public"."git_forge_connections"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "repository_revisions" ADD CONSTRAINT "repository_revisions_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "session_events" ADD CONSTRAINT "session_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_impersonator_id_users_id_fk" FOREIGN KEY ("impersonator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_original_session_id_sessions_id_fk" FOREIGN KEY ("original_session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_penpot_source_id_penpot_sources_id_fk" FOREIGN KEY ("penpot_source_id") REFERENCES "public"."penpot_sources"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_pinned_snapshot_id_penpot_snapshots_id_fk" FOREIGN KEY ("pinned_snapshot_id") REFERENCES "public"."penpot_snapshots"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "user_penpot_accounts" ADD CONSTRAINT "user_penpot_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_granted_by_user_id_users_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_source_command_id_command_requests_id_fk" FOREIGN KEY ("source_command_id") REFERENCES "public"."command_requests"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_access_tokens" ADD CONSTRAINT "workspace_access_tokens_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_access_tokens" ADD CONSTRAINT "workspace_access_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_access_tokens" ADD CONSTRAINT "workspace_access_tokens_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_agent_profiles" ADD CONSTRAINT "workspace_agent_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_agent_profiles" ADD CONSTRAINT "workspace_agent_profiles_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_agent_profiles" ADD CONSTRAINT "workspace_agent_profiles_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_agent_skills" ADD CONSTRAINT "workspace_agent_skills_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_agent_skills" ADD CONSTRAINT "workspace_agent_skills_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_imports" ADD CONSTRAINT "workspace_imports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_imports" ADD CONSTRAINT "workspace_imports_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_prompts" ADD CONSTRAINT "workspace_prompts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_prompts" ADD CONSTRAINT "workspace_prompts_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_provisioning" ADD CONSTRAINT "workspace_provisioning_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_provisioning" ADD CONSTRAINT "workspace_provisioning_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_schedule_id_workspace_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."workspace_schedules"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_triggered_by_user_id_users_id_fk" FOREIGN KEY ("triggered_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_agent_profile_id_workspace_agent_profiles_id_fk" FOREIGN KEY ("agent_profile_id") REFERENCES "public"."workspace_agent_profiles"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "ai_usage_workspace_owner_run_idx" ON "ai_usage_calls" USING btree ("workspace_id","owner_user_id","run_id");
--> statement-breakpoint
CREATE INDEX "analysis_session_attempt_retry_idx" ON "analysis_session_attempts" USING btree ("status","retry_at");
--> statement-breakpoint
CREATE INDEX "analysis_session_event_workspace_session_sequence_idx" ON "analysis_session_events" USING btree ("workspace_id","analysis_session_id","sequence");
--> statement-breakpoint
CREATE INDEX "analysis_session_finding_workspace_session_idx" ON "analysis_session_findings" USING btree ("workspace_id","analysis_session_id");
--> statement-breakpoint
CREATE INDEX "analysis_session_workspace_created_idx" ON "analysis_sessions" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "analysis_session_workspace_status_idx" ON "analysis_sessions" USING btree ("workspace_id","status");
--> statement-breakpoint
CREATE INDEX "application_index_run_workspace_created_idx" ON "application_index_runs" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "audit_workspace_created_idx" ON "audit_events" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "code_review_finding_review_idx" ON "code_review_findings" USING btree ("workspace_id","review_id");
--> statement-breakpoint
CREATE INDEX "code_review_workspace_session_idx" ON "code_reviews" USING btree ("workspace_id","analysis_session_id","created_at");
--> statement-breakpoint
CREATE INDEX "command_source_target_reconcile_due" ON "command_source_targets" USING btree ("reconcile_at");
--> statement-breakpoint
CREATE INDEX "context_drafts_workspace_updated_idx" ON "context_drafts" USING btree ("workspace_id","updated_at");
--> statement-breakpoint
CREATE INDEX "context_index_run_workspace_created_idx" ON "context_index_runs" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "context_review_workspace_updated_idx" ON "context_reviews" USING btree ("workspace_id","updated_at");
--> statement-breakpoint
CREATE INDEX "draft_ai_reviews_latest_idx" ON "draft_ai_reviews" USING btree ("draft_id","requested_at","id");
--> statement-breakpoint
CREATE INDEX "git_forge_webhook_delivery_pending_idx" ON "git_forge_webhook_deliveries" USING btree ("status","created_at");
--> statement-breakpoint
CREATE INDEX "git_forge_webhook_delivery_push_lookup_idx" ON "git_forge_webhook_deliveries" USING btree ("connection_id","event_kind","status","repository_id","ref","after_revision");
--> statement-breakpoint
CREATE INDEX "indexed_application_file_search_idx" ON "indexed_application_files" USING gin (to_tsvector('simple', "search_document"));
--> statement-breakpoint
CREATE INDEX "indexed_application_symbol_run_name_idx" ON "indexed_application_symbols" USING btree ("run_id","name");
--> statement-breakpoint
CREATE INDEX "indexed_application_symbol_search_idx" ON "indexed_application_symbols" USING gin (to_tsvector('simple', "search_document"));
--> statement-breakpoint
CREATE INDEX "indexed_context_artifact_run_stable_id_idx" ON "indexed_context_artifacts" USING btree ("run_id","stable_id");
--> statement-breakpoint
CREATE INDEX "indexed_context_artifact_search_idx" ON "indexed_context_artifacts" USING gin (to_tsvector('simple', "search_document"));
--> statement-breakpoint
CREATE INDEX "indexed_context_link_target_idx" ON "indexed_context_links" USING btree ("run_id","resolved_target_artifact_id");
--> statement-breakpoint
CREATE INDEX "indexed_context_relationship_source_idx" ON "indexed_context_relationships" USING btree ("run_id","source_artifact_id");
--> statement-breakpoint
CREATE INDEX "indexed_context_relationship_target_idx" ON "indexed_context_relationships" USING btree ("run_id","resolved_target_artifact_id");
--> statement-breakpoint
CREATE INDEX "interactive_thread_workspace_idx" ON "interactive_threads" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "interactive_thread_schedule_idx" ON "interactive_threads" USING btree ("schedule_id");
--> statement-breakpoint
CREATE INDEX "interactive_thread_parent_idx" ON "interactive_threads" USING btree ("parent_thread_id");
--> statement-breakpoint
CREATE INDEX "job_outbox_pending_idx" ON "job_outbox" USING btree ("dispatched_at","created_at");
--> statement-breakpoint
CREATE INDEX "login_attempts_updated_idx" ON "login_attempts" USING btree ("updated_at");
--> statement-breakpoint
CREATE INDEX "mcp_token_workspace_user_idx" ON "mcp_tokens" USING btree ("workspace_id","user_id");
--> statement-breakpoint
CREATE INDEX "oidc_login_attempts_expiry" ON "oidc_login_attempts" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX "penpot_source_poll_idx" ON "penpot_sources" USING btree ("next_poll_at");
--> statement-breakpoint
CREATE INDEX "pi_durable_operation_session_idx" ON "pi_durable_operations" USING btree ("workspace_id","analysis_session_id");
--> statement-breakpoint
CREATE INDEX "proposal_review_draft_idx" ON "proposal_review_inputs" USING btree ("draft_id");
--> statement-breakpoint
CREATE INDEX "repository_revision_connection_idx" ON "repository_revisions" USING btree ("connection_id","synchronized_at");
--> statement-breakpoint
CREATE INDEX "events_workspace_id_idx" ON "session_events" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "sessions_original_session_idx" ON "sessions" USING btree ("original_session_id");
--> statement-breakpoint
CREATE INDEX "story_design_link_story_idx" ON "story_design_links" USING btree ("workspace_id","story_artifact_id");
--> statement-breakpoint
CREATE INDEX "workbench_command_grants_thread_idx" ON "workbench_command_grants" USING btree ("workspace_id","thread_id","created_at");
--> statement-breakpoint
CREATE INDEX "workspace_access_token_workspace_user_idx" ON "workspace_access_tokens" USING btree ("workspace_id","user_id");
--> statement-breakpoint
CREATE INDEX "workspace_agent_profile_workspace_scope_idx" ON "workspace_agent_profiles" USING btree ("workspace_id","scope","owner_user_id");
--> statement-breakpoint
CREATE INDEX "workspace_agent_skill_workspace_idx" ON "workspace_agent_skills" USING btree ("workspace_id","enabled");
--> statement-breakpoint
CREATE INDEX "workspace_imports_workspace_created_idx" ON "workspace_imports" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "workspace_imports_credential_expiry_idx" ON "workspace_imports" USING btree ("credential_expires_at") WHERE "workspace_imports"."credential_encrypted" is not null;
--> statement-breakpoint
CREATE INDEX "workspace_prompts_workspace_idx" ON "workspace_prompts" USING btree ("workspace_id");
--> statement-breakpoint
CREATE INDEX "workspace_schedule_runs_schedule_created_idx" ON "workspace_schedule_runs" USING btree ("schedule_id","created_at");
--> statement-breakpoint
CREATE INDEX "workspace_schedule_runs_workspace_status_idx" ON "workspace_schedule_runs" USING btree ("workspace_id","status");
--> statement-breakpoint
CREATE INDEX "workspace_schedule_runs_thread_idx" ON "workspace_schedule_runs" USING btree ("thread_id");
--> statement-breakpoint
CREATE INDEX "workspace_schedules_workspace_status_idx" ON "workspace_schedules" USING btree ("workspace_id","status");
--> statement-breakpoint
CREATE INDEX "workspace_schedules_due_idx" ON "workspace_schedules" USING btree ("status","next_run_at");
--> statement-breakpoint
CREATE FUNCTION mark_analysis_sessions_stale_from_repository_connection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE analysis_sessions AS session
    SET stale_at = clock_timestamp()
    FROM analysis_session_sources AS source
    WHERE source.workspace_id = session.workspace_id
      AND source.analysis_session_id = session.id
      AND source.connection_id = OLD.id
      AND session.stale_at IS NULL;
    RETURN OLD;
  END IF;

  UPDATE analysis_sessions AS session
  SET stale_at = clock_timestamp()
  FROM analysis_session_sources AS source
  WHERE source.workspace_id = session.workspace_id
    AND source.analysis_session_id = session.id
    AND source.workspace_id = NEW.workspace_id
    AND source.connection_id = NEW.id
    AND session.stale_at IS NULL
    AND (
      OLD.status IS DISTINCT FROM NEW.status
      OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
      OR source.source_generation IS DISTINCT FROM NEW.source_generation
      OR source.revision IS DISTINCT FROM NEW.current_revision
    );
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER repository_connection_stales_analysis_sessions
AFTER UPDATE OF status, source_generation, current_revision, deleted_at OR DELETE
ON repository_connections
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_repository_connection();
--> statement-breakpoint
CREATE FUNCTION mark_analysis_sessions_stale_from_repository_connection_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE analysis_sessions AS session
  SET stale_at = clock_timestamp()
  FROM analysis_session_sources AS source
  WHERE source.workspace_id = session.workspace_id
    AND source.analysis_session_id = session.id
    AND source.workspace_id = NEW.workspace_id
    AND source.availability = 'unavailable'
    AND source.connection_id IS NULL
    AND (
      (NEW.kind = 'context' AND source.kind = 'context')
      OR (NEW.kind = 'primary_application' AND source.kind = 'code')
    )
    AND session.stale_at IS NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER repository_connection_insert_stales_analysis_sessions
AFTER INSERT
ON repository_connections
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_repository_connection_insert();
--> statement-breakpoint
CREATE FUNCTION mark_analysis_sessions_stale_from_context_index()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'completed' AND NEW.current THEN
    UPDATE analysis_sessions AS session
    SET stale_at = clock_timestamp()
    FROM analysis_session_sources AS source
    WHERE source.workspace_id = session.workspace_id
      AND source.analysis_session_id = session.id
      AND source.kind = 'context'
      AND source.connection_id = NEW.connection_id
      AND (source.availability = 'unavailable' OR source.context_index_run_id IS DISTINCT FROM NEW.id)
      AND session.stale_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER context_index_stales_analysis_sessions
AFTER INSERT OR UPDATE OF status, current
ON context_index_runs
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_context_index();
--> statement-breakpoint
CREATE FUNCTION mark_analysis_sessions_stale_from_application_index()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'completed' AND NEW.current THEN
    UPDATE analysis_sessions AS session
    SET stale_at = clock_timestamp()
    FROM analysis_session_sources AS source
    WHERE source.workspace_id = session.workspace_id
      AND source.analysis_session_id = session.id
      AND source.kind = 'code'
      AND source.connection_id = NEW.connection_id
      AND (source.availability = 'unavailable' OR source.application_index_run_id IS DISTINCT FROM NEW.id)
      AND session.stale_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER application_index_stales_analysis_sessions
AFTER INSERT OR UPDATE OF status, current
ON application_index_runs
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_application_index();
--> statement-breakpoint
CREATE FUNCTION command_source_identity_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'command_source_targets' THEN
    IF (NEW.workspace_id, NEW.execution_operation_id, NEW.descriptor, NEW.descriptor_digest, NEW.created_at, NEW.deadline_at, NEW.attempt_limit)
       IS DISTINCT FROM (OLD.workspace_id, OLD.execution_operation_id, OLD.descriptor, OLD.descriptor_digest, OLD.created_at, OLD.deadline_at, OLD.attempt_limit)
       OR NEW.attempts < OLD.attempts OR (OLD.state IN ('prepared', 'failed') AND NEW.state <> OLD.state)
       OR (OLD.state = 'failed' AND (NEW.reason, NEW.failure_operation_id) IS DISTINCT FROM (OLD.reason, OLD.failure_operation_id)) THEN
      RAISE EXCEPTION 'command source target identity is immutable';
    END IF;
  ELSE
    IF (NEW.request_operation_id, NEW.workspace_id, NEW.execution_operation_id, NEW.descriptor_digest, NEW.body_digest, NEW.action)
       IS DISTINCT FROM (OLD.request_operation_id, OLD.workspace_id, OLD.execution_operation_id, OLD.descriptor_digest, OLD.body_digest, OLD.action) THEN
      RAISE EXCEPTION 'command source delivery identity is immutable';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER command_source_target_immutable BEFORE UPDATE ON command_source_targets FOR EACH ROW EXECUTE FUNCTION command_source_identity_immutable();
--> statement-breakpoint
CREATE TRIGGER command_source_delivery_immutable BEFORE UPDATE ON command_source_deliveries FOR EACH ROW EXECUTE FUNCTION command_source_identity_immutable();
--> statement-breakpoint
ALTER TABLE command_source_deliveries ADD CONSTRAINT command_source_delivery_action_ownership UNIQUE (workspace_id, execution_operation_id, descriptor_digest, request_operation_id);
--> statement-breakpoint
ALTER TABLE command_source_targets ADD CONSTRAINT command_source_active_delivery_fk FOREIGN KEY (workspace_id, execution_operation_id, descriptor_digest, active_delivery_id) REFERENCES command_source_deliveries (workspace_id, execution_operation_id, descriptor_digest, request_operation_id) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE command_source_targets ADD CONSTRAINT command_source_failure_delivery_fk FOREIGN KEY (workspace_id, execution_operation_id, descriptor_digest, failure_operation_id) REFERENCES command_source_deliveries (workspace_id, execution_operation_id, descriptor_digest, request_operation_id) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION assign_workspace_resource_number() RETURNS trigger AS $$
BEGIN
  IF NEW.number IS NULL OR NEW.number <= 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_NAME || ':' || NEW.workspace_id::text));
    EXECUTE format('SELECT COALESCE(MAX(number), 0) + 1 FROM %I WHERE workspace_id = $1', TG_TABLE_NAME)
      INTO NEW.number
      USING NEW.workspace_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER context_drafts_assign_number BEFORE INSERT ON "context_drafts" FOR EACH ROW EXECUTE FUNCTION assign_workspace_resource_number();
--> statement-breakpoint
CREATE TRIGGER analysis_sessions_assign_number BEFORE INSERT ON "analysis_sessions" FOR EACH ROW EXECUTE FUNCTION assign_workspace_resource_number();
--> statement-breakpoint
CREATE TRIGGER interactive_threads_assign_number BEFORE INSERT ON "interactive_threads" FOR EACH ROW EXECUTE FUNCTION assign_workspace_resource_number();
