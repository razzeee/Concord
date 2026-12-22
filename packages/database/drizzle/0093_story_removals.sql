ALTER TABLE story_deliveries ADD COLUMN removal text;
--> statement-breakpoint
UPDATE story_deliveries SET removal = 'pending'
WHERE post_id IN (SELECT id FROM federated_stories WHERE retired_at IS NOT NULL);
--> statement-breakpoint
CREATE INDEX story_removals_pending ON story_deliveries (post_id) WHERE removal = 'pending';
