CREATE TABLE "oidc_identities" (
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"user_id" uuid NOT NULL CONSTRAINT "oidc_identities_user_id_users_id_fk" REFERENCES "users"("id") ON DELETE cascade,
	CONSTRAINT "oidc_identities_issuer_subject_pk" PRIMARY KEY ("issuer", "subject")
);
--> statement-breakpoint
CREATE TABLE "oidc_login_attempts" (
	"cookie_hash" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"nonce" text NOT NULL,
	"verifier" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "oidc_login_attempts_expiry" ON "oidc_login_attempts" ("expires_at");
