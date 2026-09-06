ALTER TYPE "public"."analysis_session_lifecycle" ADD VALUE 'waiting_for_approval';--> statement-breakpoint
CREATE TABLE "command_executions" (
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
	"state" text DEFAULT 'queued' NOT NULL,
	"applied_limits" jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_executions_command_id_unique" UNIQUE("command_id"),
	CONSTRAINT "command_executions_operation_id_unique" UNIQUE("operation_id"),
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
ALTER TABLE "analysis_session_attempts" DROP CONSTRAINT "analysis_session_attempt_terminal_completed_at";--> statement-breakpoint
ALTER TABLE "analysis_sessions" DROP CONSTRAINT "analysis_session_terminal_completed_at";--> statement-breakpoint
ALTER TABLE "job_outbox" ADD COLUMN "available_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_request_fk" FOREIGN KEY ("workspace_id","analysis_session_id","attempt_id","command_id") REFERENCES "public"."command_requests"("workspace_id","analysis_session_id","attempt_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_decision_fk" FOREIGN KEY ("command_id","command_digest","policy_decision_id") REFERENCES "public"."command_policy_decisions"("command_id","command_digest","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_authority_fk" FOREIGN KEY ("policy_decision_id","policy_outcome") REFERENCES "public"."command_policy_decisions"("id","outcome") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_executions" ADD CONSTRAINT "command_execution_consumed_review_fk" FOREIGN KEY ("command_id","command_digest","policy_decision_id","review_id","operation_id") REFERENCES "public"."command_reviews"("command_id","command_digest","policy_decision_id","id","consuming_operation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_policy_decisions" ADD CONSTRAINT "command_decision_request_fk" FOREIGN KEY ("command_id","command_digest") REFERENCES "public"."command_requests"("id","digest") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_requests" ADD CONSTRAINT "command_requests_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_requests" ADD CONSTRAINT "command_request_session_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_requests" ADD CONSTRAINT "command_request_attempt_fk" FOREIGN KEY ("analysis_session_id","attempt_id") REFERENCES "public"."analysis_session_attempts"("analysis_session_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_reviews" ADD CONSTRAINT "command_reviews_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_reviews" ADD CONSTRAINT "command_review_decision_fk" FOREIGN KEY ("command_id","command_digest","policy_decision_id") REFERENCES "public"."command_policy_decisions"("command_id","command_digest","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "command_request_one_active_per_attempt" ON "command_requests" USING btree ("attempt_id") WHERE "command_requests"."status" in ('waiting_for_approval', 'execution_queued', 'running');--> statement-breakpoint
ALTER TABLE "analysis_session_attempts" ADD CONSTRAINT "analysis_session_attempt_terminal_completed_at" CHECK (
    ("analysis_session_attempts"."status" in ('completed', 'failed', 'cancelled') and "analysis_session_attempts"."completed_at" is not null)
    or ("analysis_session_attempts"."status"::text in ('queued', 'running', 'waiting_for_approval') and "analysis_session_attempts"."completed_at" is null)
  );--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_session_terminal_completed_at" CHECK (
    ("analysis_sessions"."status" in ('completed', 'failed', 'cancelled') and "analysis_sessions"."completed_at" is not null)
    or ("analysis_sessions"."status"::text in ('queued', 'running', 'waiting_for_approval') and "analysis_sessions"."completed_at" is null)
  );