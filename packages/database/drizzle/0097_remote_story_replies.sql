CREATE TABLE remote_story_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  follow_id uuid NOT NULL REFERENCES remote_workspace_follows(id) ON DELETE CASCADE,
  story_uri text NOT NULL,
  object_uri text NOT NULL,
  activity text NOT NULL,
  parent text NOT NULL,
  author text NOT NULL,
  content text NOT NULL,
  deleted_at timestamptz,
  mentioned boolean NOT NULL DEFAULT false,
  delivery text,
  attempt uuid,
  available_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT remote_reply_object UNIQUE (follow_id, object_uri),
  CONSTRAINT remote_reply_activity UNIQUE (follow_id, activity)
);
--> statement-breakpoint
CREATE INDEX remote_reply_thread ON remote_story_replies(follow_id, story_uri, created_at);
--> statement-breakpoint
CREATE INDEX queued_remote_replies ON remote_story_replies(available_at) WHERE delivery = 'queued';
