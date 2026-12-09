ALTER TABLE "story_design_links" ADD COLUMN "mockup_source_generation" integer;--> statement-breakpoint
ALTER TABLE "story_design_links" ADD COLUMN "mockup_write_unconfirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "story_design_links" ADD COLUMN "mockup_replaces_board_id" text;