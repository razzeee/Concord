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
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_thread_id_interactive_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."interactive_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_granted_by_user_id_users_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_source_command_id_command_requests_id_fk" FOREIGN KEY ("source_command_id") REFERENCES "public"."command_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workbench_command_grants" ADD CONSTRAINT "workbench_command_grants_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workbench_command_grants_thread_idx" ON "workbench_command_grants" USING btree ("workspace_id","thread_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workbench_command_grants_active_match_uidx" ON "workbench_command_grants" USING btree ("thread_id","match_key") WHERE "workbench_command_grants"."revoked_at" is null;
