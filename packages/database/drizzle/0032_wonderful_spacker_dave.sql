CREATE TABLE "user_penpot_accounts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"base_url" text NOT NULL,
	"penpot_profile_id" text,
	"penpot_email" text NOT NULL,
	"penpot_fullname" text NOT NULL,
	"credential_encrypted" text,
	"status" text DEFAULT 'active' NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "model_override" text;--> statement-breakpoint
ALTER TABLE "user_penpot_accounts" ADD CONSTRAINT "user_penpot_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;