ALTER TABLE story_comments
  ALTER COLUMN author_id DROP NOT NULL,
  ADD COLUMN remote_actor text,
  ADD COLUMN object_uri text UNIQUE,
  ADD COLUMN activity_uri text UNIQUE,
  ADD COLUMN post_id uuid REFERENCES federated_stories(id) ON DELETE CASCADE,
  ADD CONSTRAINT story_comments_author CHECK (
    (author_id IS NOT NULL AND remote_actor IS NULL AND object_uri IS NULL AND activity_uri IS NULL AND post_id IS NULL)
    OR (author_id IS NULL AND remote_actor IS NOT NULL AND object_uri IS NOT NULL AND activity_uri IS NOT NULL AND post_id IS NOT NULL)
  );
--> statement-breakpoint
ALTER TABLE abuse_reports
  DROP CONSTRAINT abuse_reports_target_check,
  ADD CONSTRAINT abuse_reports_target_check CHECK (target IN ('account', 'workspace', 'contribution', 'reply'));
--> statement-breakpoint
CREATE TABLE skipped_story_replies (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  activity_uri text NOT NULL,
  object_uri text NOT NULL,
  PRIMARY KEY (workspace_id, activity_uri),
  UNIQUE (workspace_id, object_uri)
);
