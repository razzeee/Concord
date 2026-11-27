CREATE TABLE "rev_engine_findings" (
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
	CONSTRAINT "rev_engine_finding_lines_valid" CHECK ("rev_engine_findings"."start_line" > 0 and "rev_engine_findings"."end_line" >= "rev_engine_findings"."start_line" and "rev_engine_findings"."verifiers_confirmed" >= 0),
	CONSTRAINT "rev_engine_finding_severity_decision_valid" CHECK ("rev_engine_findings"."severity" in ('low', 'medium', 'high', 'critical') and "rev_engine_findings"."decision" in ('open', 'fixed', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "rev_engine_reviews" (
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
	CONSTRAINT "rev_engine_review_mode_valid" CHECK ("rev_engine_reviews"."mode" in ('human', 'agent') and "rev_engine_reviews"."status" in ('completed', 'failed'))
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
ALTER TABLE "rev_engine_findings" ADD CONSTRAINT "rev_engine_findings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rev_engine_findings" ADD CONSTRAINT "rev_engine_findings_review_id_rev_engine_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."rev_engine_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rev_engine_findings" ADD CONSTRAINT "rev_engine_findings_decided_by_user_id_users_id_fk" FOREIGN KEY ("decided_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rev_engine_reviews" ADD CONSTRAINT "rev_engine_reviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rev_engine_reviews" ADD CONSTRAINT "rev_engine_reviews_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rev_engine_reviews" ADD CONSTRAINT "rev_engine_review_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_agent_profiles" ADD CONSTRAINT "workspace_agent_profiles_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_agent_profiles" ADD CONSTRAINT "workspace_agent_profiles_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_agent_profiles" ADD CONSTRAINT "workspace_agent_profiles_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rev_engine_finding_review_idx" ON "rev_engine_findings" USING btree ("workspace_id","review_id");--> statement-breakpoint
CREATE INDEX "rev_engine_review_workspace_session_idx" ON "rev_engine_reviews" USING btree ("workspace_id","analysis_session_id","created_at");--> statement-breakpoint
CREATE INDEX "workspace_agent_profile_workspace_scope_idx" ON "workspace_agent_profiles" USING btree ("workspace_id","scope","owner_user_id");