ALTER TABLE story_comments
  ADD COLUMN remote_inbox text,
  ADD COLUMN personal_actor text,
  ADD COLUMN grant_id uuid,
  DROP CONSTRAINT story_comments_author,
  ADD CONSTRAINT story_comments_author CHECK (
    (author_id IS NOT NULL AND remote_actor IS NULL AND remote_inbox IS NULL AND
      ((personal_actor IS NULL AND grant_id IS NULL AND object_uri IS NULL AND activity_uri IS NULL AND post_id IS NULL)
       OR (personal_actor IS NOT NULL AND grant_id IS NOT NULL AND object_uri IS NOT NULL AND activity_uri IS NOT NULL AND post_id IS NOT NULL)))
    OR (author_id IS NULL AND remote_actor IS NOT NULL AND personal_actor IS NULL AND grant_id IS NULL AND object_uri IS NOT NULL AND activity_uri IS NOT NULL AND post_id IS NOT NULL)
  );
--> statement-breakpoint
UPDATE story_comments c SET remote_inbox = f.inbox
FROM workspace_follows f
WHERE f.active AND f.workspace_id = c.workspace_id AND f.actor = c.remote_actor;
--> statement-breakpoint
CREATE TABLE story_reply_deliveries (
  comment_id uuid NOT NULL REFERENCES story_comments(id) ON DELETE CASCADE,
  actor text NOT NULL,
  inbox text,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, actor)
);
--> statement-breakpoint
CREATE INDEX story_reply_due ON story_reply_deliveries(next_attempt) WHERE status IN ('pending','retrying');
