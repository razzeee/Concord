ALTER TABLE federated_stories ADD COLUMN updated_at timestamptz;
--> statement-breakpoint
ALTER TABLE story_deliveries ADD COLUMN is_update boolean NOT NULL DEFAULT false;
