CREATE TABLE "oidc_providers" (
	"singleton" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"issuer" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_encrypted" text NOT NULL,
	"auto_provision_users" boolean DEFAULT true NOT NULL,
	"allowed_email_domains" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oidc_provider_singleton" CHECK ("oidc_providers"."singleton" = 1)
);
