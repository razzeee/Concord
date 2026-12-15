CREATE TABLE story_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  story_id uuid NOT NULL,
  revision uuid NOT NULL REFERENCES public_story_revisions(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  text text NOT NULL,
  status text NOT NULL,
  reviewed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX story_comments_thread ON story_comments(story_id, created_at);
--> statement-breakpoint
CREATE TABLE comment_decisions (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  story_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  change jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX comment_decisions_workspace ON comment_decisions(workspace_id, sequence);
