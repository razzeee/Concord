CREATE TABLE federated_stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  story_id uuid NOT NULL,
  revision uuid NOT NULL REFERENCES public_story_revisions(id) ON DELETE CASCADE,
  approved_by uuid NOT NULL REFERENCES users(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  identity_version uuid NOT NULL,
  object_uri text NOT NULL UNIQUE,
  actor text NOT NULL,
  audience text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  permalink text NOT NULL,
  retired_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX federated_stories_active ON federated_stories (story_id) WHERE retired_at IS NULL;
--> statement-breakpoint
CREATE TABLE story_deliveries (
  post_id uuid NOT NULL REFERENCES federated_stories(id) ON DELETE CASCADE,
  follow_id uuid NOT NULL REFERENCES workspace_follows(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, follow_id)
);
--> statement-breakpoint
CREATE INDEX story_deliveries_pending ON story_deliveries (next_attempt) WHERE status IN ('pending', 'retrying');
