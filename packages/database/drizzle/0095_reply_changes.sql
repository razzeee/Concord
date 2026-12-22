ALTER TABLE story_comments
  ADD COLUMN remote_updated_at timestamptz,
  ADD COLUMN remote_deleted_at timestamptz;
--> statement-breakpoint
CREATE TABLE reply_changes (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  comment_id uuid NOT NULL REFERENCES story_comments(id) ON DELETE CASCADE,
  activity_uri text NOT NULL UNIQUE,
  decision_id uuid REFERENCES comment_decisions(id) ON DELETE CASCADE,
  version uuid NOT NULL DEFAULT gen_random_uuid()
);
--> statement-breakpoint
CREATE INDEX reply_changes_decision ON reply_changes(decision_id, sequence);
