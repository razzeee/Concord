CREATE TYPE "public"."forgejo_connection_status" AS ENUM('current', 'unavailable');--> statement-breakpoint
CREATE TYPE "public"."forgejo_error_code" AS ENUM('forgejo_credential_revoked', 'forgejo_rate_limited', 'forgejo_unavailable', 'forgejo_invalid_webhook_signature', 'forgejo_invalid_webhook_payload');--> statement-breakpoint
CREATE TYPE "public"."forgejo_webhook_delivery_status" AS ENUM('pending', 'processed', 'ignored', 'failed');--> statement-breakpoint
CREATE TABLE "forgejo_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"base_url" text NOT NULL,
	"api_token_encrypted" text NOT NULL,
	"webhook_secret_encrypted" text NOT NULL,
	"webhook_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"account_id" bigint NOT NULL,
	"account_username" text NOT NULL,
	"status" "forgejo_connection_status" DEFAULT 'current' NOT NULL,
	"error_code" "forgejo_error_code",
	"generation" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forgejo_connections_webhook_id_unique" UNIQUE("webhook_id"),
	CONSTRAINT "forgejo_connection_account_id_positive" CHECK ("forgejo_connections"."account_id" > 0),
	CONSTRAINT "forgejo_connection_generation_positive" CHECK ("forgejo_connections"."generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "forgejo_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"raw_body" text NOT NULL,
	"checksum" text NOT NULL,
	"status" "forgejo_webhook_delivery_status" DEFAULT 'pending' NOT NULL,
	"error_code" "forgejo_error_code",
	"attempts" integer DEFAULT 0 NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forgejo_webhook_delivery_attempts_nonnegative" CHECK ("forgejo_webhook_deliveries"."attempts" >= 0),
	CONSTRAINT "forgejo_webhook_delivery_checksum_valid" CHECK ("forgejo_webhook_deliveries"."checksum" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "forgejo_connection_id" uuid;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "external_repository_id" bigint;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "full_name" text;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "default_branch" text;--> statement-breakpoint
ALTER TABLE "forgejo_connections" ADD CONSTRAINT "forgejo_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forgejo_webhook_deliveries" ADD CONSTRAINT "forgejo_webhook_deliveries_connection_id_forgejo_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."forgejo_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "forgejo_connection_workspace_unique" ON "forgejo_connections" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "forgejo_webhook_delivery_connection_delivery_unique" ON "forgejo_webhook_deliveries" USING btree ("connection_id","delivery_id");--> statement-breakpoint
CREATE INDEX "forgejo_webhook_delivery_pending_idx" ON "forgejo_webhook_deliveries" USING btree ("status","created_at");--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connections_forgejo_connection_id_forgejo_connections_id_fk" FOREIGN KEY ("forgejo_connection_id") REFERENCES "public"."forgejo_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_connections" ADD CONSTRAINT "repository_connection_forgejo_metadata_complete" CHECK (
    "repository_connections"."forgejo_connection_id" is null
    or ("repository_connections"."external_repository_id" is not null and "repository_connections"."external_repository_id" > 0 and "repository_connections"."full_name" is not null and "repository_connections"."default_branch" is not null)
  );