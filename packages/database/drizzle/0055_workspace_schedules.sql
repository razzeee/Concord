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
ALTER TABLE "interactive_threads" ADD COLUMN "schedule_id" uuid;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "schedule_run_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_schedule_id_workspace_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."workspace_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_schedule_runs" ADD CONSTRAINT "workspace_schedule_runs_triggered_by_user_id_users_id_fk" FOREIGN KEY ("triggered_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_agent_profile_id_workspace_agent_profiles_id_fk" FOREIGN KEY ("agent_profile_id") REFERENCES "public"."workspace_agent_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_schedules" ADD CONSTRAINT "workspace_schedules_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_schedule_runs_schedule_created_idx" ON "workspace_schedule_runs" USING btree ("schedule_id","created_at");--> statement-breakpoint
CREATE INDEX "workspace_schedule_runs_workspace_status_idx" ON "workspace_schedule_runs" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "workspace_schedule_runs_thread_idx" ON "workspace_schedule_runs" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "workspace_schedules_workspace_status_idx" ON "workspace_schedules" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "workspace_schedules_due_idx" ON "workspace_schedules" USING btree ("status","next_run_at");--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_schedule_id_workspace_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."workspace_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interactive_thread_schedule_idx" ON "interactive_threads" USING btree ("schedule_id");