CREATE TABLE public_story_follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  story_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE (story_id, user_id)
);
--> statement-breakpoint
CREATE TABLE public_story_notifications (
  follow_id uuid NOT NULL REFERENCES public_story_follows(id) ON DELETE CASCADE,
  revision uuid NOT NULL REFERENCES public_story_revisions(id) ON DELETE CASCADE,
  PRIMARY KEY (follow_id, revision)
);
