CREATE TABLE "interactive_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"agent_profile_id" uuid NOT NULL,
	"title" text NOT NULL,
	"story_artifact_id" text,
	"story_path" text,
	"branch" text NOT NULL,
	"base_branch" text DEFAULT 'main' NOT NULL,
	"worktree_path" text NOT NULL,
	"storage_path" text NOT NULL,
	"pull_request_number" integer,
	"pull_request_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_agent_profile_id_workspace_agent_profiles_id_fk" FOREIGN KEY ("agent_profile_id") REFERENCES "public"."workspace_agent_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interactive_thread_workspace_idx" ON "interactive_threads" USING btree ("workspace_id","created_at");