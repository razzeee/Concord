CREATE TABLE remote_stories (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  follow_id uuid NOT NULL REFERENCES remote_workspace_follows(id) ON DELETE CASCADE,
  object_uri text NOT NULL,
  version timestamptz NOT NULL,
  story jsonb,
  PRIMARY KEY (user_id, object_uri)
);
--> statement-breakpoint
CREATE INDEX remote_stories_follow ON remote_stories(follow_id, version);
--> statement-breakpoint
CREATE TABLE remote_story_activities (
  follow_id uuid NOT NULL REFERENCES remote_workspace_follows(id) ON DELETE CASCADE,
  activity text NOT NULL,
  object_uri text NOT NULL,
  kind text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follow_id, activity)
);
