CREATE TABLE "workspace_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_access_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "workspace_access_token_hash_valid" CHECK ("workspace_access_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "workspace_access_token_scopes_non_empty" CHECK (cardinality("workspace_access_tokens"."scopes") > 0)
);
--> statement-breakpoint
ALTER TABLE "workspace_access_tokens" ADD CONSTRAINT "workspace_access_tokens_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_access_tokens" ADD CONSTRAINT "workspace_access_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_access_tokens" ADD CONSTRAINT "workspace_access_tokens_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_access_token_workspace_user_idx" ON "workspace_access_tokens" USING btree ("workspace_id","user_id");