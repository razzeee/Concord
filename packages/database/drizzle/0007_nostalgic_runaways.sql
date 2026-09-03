ALTER TYPE "public"."draft_status" ADD VALUE 'conflicted';--> statement-breakpoint
ALTER TYPE "public"."draft_status" ADD VALUE 'abandoned';--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "base_generation" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "conflict_revision" text;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "conflict_content" text;--> statement-breakpoint
ALTER TABLE "context_drafts" ADD COLUMN "conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL;