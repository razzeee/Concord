CREATE TYPE "public"."context_publication_mode" AS ENUM('direct', 'forgejo_review');--> statement-breakpoint
CREATE TYPE "public"."context_review_state" AS ENUM('open', 'approved', 'merged', 'closed', 'stale', 'unavailable');--> statement-breakpoint
ALTER TYPE "public"."draft_status" ADD VALUE 'reviewing' BEFORE 'published';--> statement-breakpoint
CREATE TABLE "context_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"forgejo_connection_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"target_branch" text NOT NULL,
	"target_revision" text NOT NULL,
	"head_branch" text NOT NULL,
	"head_revision" text,
	"external_pull_request_id" bigint,
	"pull_request_number" integer,
	"pull_request_url" text,
	"state" "context_review_state" DEFAULT 'open' NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"merged_revision" text,
	"merged_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"error_code" text,
	"error_message" text,
	"error_details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "context_reviews_operation_id_unique" UNIQUE("operation_id"),
	CONSTRAINT "context_review_generation_positive" CHECK ("context_reviews"."generation" > 0),
	CONSTRAINT "context_review_target_revision_valid" CHECK ("context_reviews"."target_revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_review_head_revision_valid" CHECK ("context_reviews"."head_revision" is null or "context_reviews"."head_revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_review_merged_revision_valid" CHECK ("context_reviews"."merged_revision" is null or "context_reviews"."merged_revision" ~ '^[0-9a-f]{40,64}$'),
	CONSTRAINT "context_review_pull_request_complete" CHECK (
    ("context_reviews"."external_pull_request_id" is null and "context_reviews"."pull_request_number" is null and "context_reviews"."pull_request_url" is null)
    or ("context_reviews"."external_pull_request_id" > 0 and "context_reviews"."pull_request_number" > 0 and "context_reviews"."pull_request_url" is not null)
  ),
	CONSTRAINT "context_review_approval_complete" CHECK (
    ("context_reviews"."approved_by" is null and "context_reviews"."approved_at" is null)
    or ("context_reviews"."approved_by" is not null and "context_reviews"."approved_at" is not null)
  ),
	CONSTRAINT "context_review_merge_complete" CHECK (
    ("context_reviews"."merged_revision" is null and "context_reviews"."merged_at" is null)
    or ("context_reviews"."merged_revision" is not null and "context_reviews"."merged_at" is not null)
  ),
	CONSTRAINT "context_review_error_complete" CHECK (
    ("context_reviews"."error_code" is null and "context_reviews"."error_message" is null)
    or ("context_reviews"."error_code" is not null and "context_reviews"."error_message" is not null)
  )
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "context_publication_mode" "context_publication_mode" DEFAULT 'direct' NOT NULL;--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_draft_id_context_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."context_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_connection_id_repository_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."repository_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_reviews" ADD CONSTRAINT "context_reviews_forgejo_connection_id_forgejo_connections_id_fk" FOREIGN KEY ("forgejo_connection_id") REFERENCES "public"."forgejo_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "context_review_draft_generation_unique" ON "context_reviews" USING btree ("draft_id","generation");--> statement-breakpoint
CREATE UNIQUE INDEX "context_review_pull_request_unique" ON "context_reviews" USING btree ("forgejo_connection_id","external_pull_request_id");--> statement-breakpoint
CREATE INDEX "context_review_workspace_updated_idx" ON "context_reviews" USING btree ("workspace_id","updated_at");