CREATE TYPE "public"."repository_kind" AS ENUM('context', 'primary_application');--> statement-breakpoint
CREATE TYPE "public"."repository_status" AS ENUM('current', 'stale', 'unavailable', 'never_synchronized');--> statement-breakpoint
CREATE TABLE "repository_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "repository_kind" NOT NULL,
	"url" text,
	"ref" text,
	"credential_encrypted" text,
	"pending_url" text,
	"pending_ref" text,
	"pending_credential_encrypted" text,
	"generation" integer DEFAULT 1 NOT NULL,
	"status" "repository_status" DEFAULT 'never_synchronized' NOT NULL,
	"current_revision" text,
	"source_timestamp" timestamp with time zone,
	"synchronized_at" timestamp with time zone,
	"error_code" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repository_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"revision" text NOT NULL,
	"url" text NOT NULL,
	"ref" text NOT NULL,
	"source_timestamp" timestamp with time zone NOT NULL,
	"synchronized_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_revisions" ADD CONSTRAINT "repository_revisions_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_connection_workspace_kind_unique" ON "repository_connections" USING btree ("workspace_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "repository_revision_operation_unique" ON "repository_revisions" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "repository_revision_connection_idx" ON "repository_revisions" USING btree ("connection_id","synchronized_at");