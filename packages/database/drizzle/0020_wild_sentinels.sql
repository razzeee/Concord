CREATE TABLE "penpot_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"base_url" text NOT NULL,
	"api_token_encrypted" text NOT NULL,
	"account_id" uuid NOT NULL,
	"account_name" text NOT NULL,
	"source_generation" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'current' NOT NULL,
	"error_code" text,
	"generation" integer DEFAULT 1 NOT NULL,
	"webhook_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"webhook_secret_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_connections_workspace_id_unique" UNIQUE("workspace_id"),
	CONSTRAINT "penpot_connections_webhook_id_unique" UNIQUE("webhook_id"),
	CONSTRAINT "penpot_connection_generation_positive" CHECK ("penpot_connections"."generation" > 0),
	CONSTRAINT "penpot_connection_source_generation_positive" CHECK ("penpot_connections"."source_generation" > 0),
	CONSTRAINT "penpot_connection_status_valid" CHECK ("penpot_connections"."status" in ('current', 'unavailable')),
	CONSTRAINT "penpot_connection_webhook_hash_valid" CHECK ("penpot_connections"."webhook_secret_hash" is null or "penpot_connections"."webhook_secret_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "penpot_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"source_generation" integer NOT NULL,
	"source_revision" text NOT NULL,
	"external_snapshot_id" uuid,
	"checksum" text NOT NULL,
	"source_url" text NOT NULL,
	"source_modified_at" timestamp with time zone NOT NULL,
	"objects" jsonb NOT NULL,
	"document_key" text NOT NULL,
	"document_checksum" text NOT NULL,
	"document_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_snapshot_revision_unique" UNIQUE("source_id","source_generation","source_revision"),
	CONSTRAINT "penpot_snapshot_external_id_unique" UNIQUE("source_id","source_generation","external_snapshot_id"),
	CONSTRAINT "penpot_snapshot_source_id_unique" UNIQUE("source_id","id"),
	CONSTRAINT "penpot_snapshot_checksum_valid" CHECK ("penpot_snapshots"."checksum" ~ '^[0-9a-f]{64}$' and "penpot_snapshots"."document_checksum" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "penpot_snapshot_document_bytes_positive" CHECK ("penpot_snapshots"."document_bytes" > 0),
	CONSTRAINT "penpot_snapshot_generation_positive" CHECK ("penpot_snapshots"."source_generation" > 0)
);
--> statement-breakpoint
CREATE TABLE "penpot_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'stale' NOT NULL,
	"error_code" text,
	"source_url" text,
	"current_snapshot_id" uuid,
	"generation" integer DEFAULT 1 NOT NULL,
	"synchronized_generation" integer,
	"lease_id" uuid,
	"lease_expires_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"synchronized_at" timestamp with time zone,
	"next_poll_at" timestamp with time zone DEFAULT now() + interval '5 minutes' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_source_file_unique" UNIQUE("connection_id","file_id"),
	CONSTRAINT "penpot_source_generation_positive" CHECK ("penpot_sources"."generation" > 0),
	CONSTRAINT "penpot_source_attempts_nonnegative" CHECK ("penpot_sources"."attempts" >= 0),
	CONSTRAINT "penpot_source_status_valid" CHECK ("penpot_sources"."status" in ('current', 'stale', 'unavailable', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "penpot_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"connection_generation" integer NOT NULL,
	"checksum" text NOT NULL,
	"raw_body" text NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "penpot_webhook_checksum_unique" UNIQUE("connection_id","connection_generation","checksum"),
	CONSTRAINT "penpot_webhook_checksum_valid" CHECK ("penpot_webhook_deliveries"."checksum" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "penpot_connections" ADD CONSTRAINT "penpot_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "penpot_snapshots" ADD CONSTRAINT "penpot_snapshots_source_id_penpot_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."penpot_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "penpot_sources" ADD CONSTRAINT "penpot_sources_connection_id_penpot_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."penpot_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "penpot_sources" ADD CONSTRAINT "penpot_source_current_snapshot_fk" FOREIGN KEY ("id","current_snapshot_id") REFERENCES "public"."penpot_snapshots"("source_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "penpot_webhook_deliveries" ADD CONSTRAINT "penpot_webhook_deliveries_connection_id_penpot_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."penpot_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "penpot_source_poll_idx" ON "penpot_sources" USING btree ("next_poll_at");