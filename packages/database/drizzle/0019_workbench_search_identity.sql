DELETE FROM "workbench_search_state";--> statement-breakpoint
ALTER TABLE "workbench_search_entries" ADD COLUMN "folded_text" text NOT NULL;--> statement-breakpoint
ALTER TABLE "workbench_search_entries" ADD COLUMN "folded_prompt" text;--> statement-breakpoint
ALTER TABLE "workbench_search_entries" ADD COLUMN "link_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "workbench_search_state" ADD COLUMN "journal_identity" text NOT NULL;
