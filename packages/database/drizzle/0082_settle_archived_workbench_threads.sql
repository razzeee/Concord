ALTER TABLE interactive_threads
  ADD CONSTRAINT interactive_threads_status_valid
  CHECK (status IN ('active', 'merged', 'settled')) NOT VALID;
--> statement-breakpoint
UPDATE interactive_threads SET status = 'settled' WHERE status = 'archived';
--> statement-breakpoint
UPDATE workbench_milestones
SET state = 'settled'
WHERE thread_id IS NOT NULL AND state = 'archived';
--> statement-breakpoint
ALTER TABLE interactive_threads VALIDATE CONSTRAINT interactive_threads_status_valid;
