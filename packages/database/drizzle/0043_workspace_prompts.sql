CREATE TABLE IF NOT EXISTS "workspace_prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"prompt_key" text NOT NULL,
	"content" text NOT NULL,
	"updated_by_user_id" uuid REFERENCES "users"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_prompts_workspace_key_unique" ON "workspace_prompts" USING btree ("workspace_id","prompt_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspace_prompts_workspace_idx" ON "workspace_prompts" USING btree ("workspace_id");
