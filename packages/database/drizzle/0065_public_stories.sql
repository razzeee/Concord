CREATE TABLE public_story_revisions (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  stable_id text NOT NULL,
  story_id uuid NOT NULL DEFAULT gen_random_uuid(),
  document jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz
);
--> statement-breakpoint
CREATE INDEX public_story_workspace_idx ON public_story_revisions(workspace_id, stable_id, sequence);
--> statement-breakpoint
CREATE INDEX public_story_history_idx ON public_story_revisions(story_id, sequence);
