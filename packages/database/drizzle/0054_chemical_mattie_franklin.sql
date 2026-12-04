CREATE TYPE "public"."workspace_import_kind" AS ENUM('code', 'stories');--> statement-breakpoint
CREATE TYPE "public"."workspace_import_provider" AS ENUM('git', 'github', 'jira', 'gitlab');--> statement-breakpoint
CREATE TYPE "public"."workspace_import_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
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
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "deactivated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_imports" ADD CONSTRAINT "workspace_imports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_imports" ADD CONSTRAINT "workspace_imports_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_imports_active_kind_unique" ON "workspace_imports" USING btree ("workspace_id","kind") WHERE "workspace_imports"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "workspace_imports_workspace_created_idx" ON "workspace_imports" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "workspace_imports_credential_expiry_idx" ON "workspace_imports" USING btree ("credential_expires_at") WHERE "workspace_imports"."credential_encrypted" is not null;