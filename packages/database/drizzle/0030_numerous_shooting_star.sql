CREATE TABLE "story_design_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"story_artifact_id" text NOT NULL,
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
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_penpot_source_id_penpot_sources_id_fk" FOREIGN KEY ("penpot_source_id") REFERENCES "public"."penpot_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_pinned_snapshot_id_penpot_snapshots_id_fk" FOREIGN KEY ("pinned_snapshot_id") REFERENCES "public"."penpot_snapshots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_design_links" ADD CONSTRAINT "story_design_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "story_design_link_unique" ON "story_design_links" USING btree ("workspace_id","story_artifact_id","penpot_source_id","penpot_object_id");--> statement-breakpoint
CREATE INDEX "story_design_link_story_idx" ON "story_design_links" USING btree ("workspace_id","story_artifact_id");