CREATE TABLE "story_browser_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"story_id" text NOT NULL,
	"capabilities" text[] NOT NULL,
	"proposal" jsonb NOT NULL,
	"confirmed_by" uuid NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"observation" text NOT NULL,
	"require_screenshot" boolean DEFAULT false NOT NULL,
	"screenshot" jsonb
);
--> statement-breakpoint
ALTER TABLE "story_browser_checks" ADD CONSTRAINT "story_browser_checks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "story_browser_checks_history_idx" ON "story_browser_checks" USING btree ("workspace_id","story_id","confirmed_at");