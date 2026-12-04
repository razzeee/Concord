CREATE TABLE "pi_runner_installations" (
	"singleton" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"activation_id" uuid NOT NULL,
	CONSTRAINT "pi_runner_singleton" CHECK ("pi_runner_installations"."singleton" = 1)
);
--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "guest" jsonb;
