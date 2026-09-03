CREATE TYPE "public"."draft_status" AS ENUM('draft', 'publishing', 'published', 'stale');--> statement-breakpoint
CREATE TABLE "context_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"path" text NOT NULL,
	"base_revision" text NOT NULL,
	"base_content" text,
	"artifact" jsonb NOT NULL,
	"rendered_markdown" text NOT NULL,
	"status" "draft_status" DEFAULT 'draft' NOT NULL,
	"publication_operation_id" uuid,
	"publish_requested_at" timestamp with time zone,
	"branch" text,
	"published_revision" text,
	"published_markdown" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_drafts_publication_operation_id_unique" UNIQUE("publication_operation_id")
);
--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "context_drafts_workspace_updated_idx" ON "context_drafts" USING btree ("workspace_id","updated_at");