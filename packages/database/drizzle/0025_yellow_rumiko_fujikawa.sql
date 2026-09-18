CREATE TABLE "opencode_operations" (
	"workspace_id" uuid NOT NULL,
	"analysis_session_id" uuid NOT NULL,
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"request_hash" text NOT NULL,
	"version" integer NOT NULL,
	"checkpoint" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opencode_operation_version_nonnegative" CHECK ("opencode_operations"."version" >= 0),
	CONSTRAINT "opencode_operation_request_hash_valid" CHECK ("opencode_operations"."request_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "opencode_operations" ADD CONSTRAINT "opencode_operation_session_workspace_fk" FOREIGN KEY ("workspace_id","analysis_session_id") REFERENCES "public"."analysis_sessions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "opencode_operation_session_idx" ON "opencode_operations" USING btree ("workspace_id","analysis_session_id");