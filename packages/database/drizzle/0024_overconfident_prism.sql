CREATE TABLE "pilot_fixture_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"installation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"identity" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pilot_installations" (
	"singleton" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"id" uuid NOT NULL,
	"plan_hash" text NOT NULL,
	"source_hash" text NOT NULL,
	"database_oid" text NOT NULL,
	"database_system_identifier" text NOT NULL,
	"phase" text DEFAULT 'initializing' NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"owner" jsonb,
	"drain_operations" uuid[] DEFAULT ARRAY[]::uuid[] NOT NULL,
	"administrator_id" uuid,
	"reviewer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pilot_installations_id_unique" UNIQUE("id"),
	CONSTRAINT "pilot_singleton" CHECK ("pilot_installations"."singleton" = 1),
	CONSTRAINT "pilot_hashes" CHECK ("pilot_installations"."plan_hash" ~ '^[a-f0-9]{64}$' and "pilot_installations"."source_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "pilot_phase" CHECK ("pilot_installations"."phase" in ('initializing','normal','draining','physical','restoring','blocked')),
	CONSTRAINT "pilot_generation" CHECK ("pilot_installations"."generation" > 0),
	CONSTRAINT "pilot_users" CHECK (("pilot_installations"."administrator_id" is null and "pilot_installations"."reviewer_id" is null) or ("pilot_installations"."administrator_id" is not null and "pilot_installations"."reviewer_id" is not null and "pilot_installations"."administrator_id" <> "pilot_installations"."reviewer_id"))
);
--> statement-breakpoint
ALTER TABLE "pilot_fixture_receipts" ADD CONSTRAINT "pilot_fixture_receipts_installation_id_pilot_installations_id_fk" FOREIGN KEY ("installation_id") REFERENCES "public"."pilot_installations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_installations" ADD CONSTRAINT "pilot_installations_administrator_id_users_id_fk" FOREIGN KEY ("administrator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_installations" ADD CONSTRAINT "pilot_installations_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;