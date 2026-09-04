CREATE TYPE "public"."workspace_provisioning_status" AS ENUM('provisioning', 'failed', 'ready');--> statement-breakpoint
CREATE TABLE "workspace_provisioning" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"operation_id" uuid NOT NULL,
	"requested_by_user_id" uuid,
	"status" "workspace_provisioning_status" DEFAULT 'provisioning' NOT NULL,
	"step" text DEFAULT 'starting' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"retry_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_provisioning_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "workspace_provisioning_attempts_nonnegative" CHECK ("workspace_provisioning"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "forgejo_connections" ADD COLUMN "managed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "managed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_provisioning" ADD CONSTRAINT "workspace_provisioning_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_provisioning" ADD CONSTRAINT "workspace_provisioning_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;