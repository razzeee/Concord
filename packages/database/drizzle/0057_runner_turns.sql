ALTER TABLE personal_runners ADD COLUMN model text;
--> statement-breakpoint
ALTER TABLE interactive_threads ADD COLUMN personal_runner_id uuid;
