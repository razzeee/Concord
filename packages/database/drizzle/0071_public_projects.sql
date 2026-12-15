CREATE TABLE public_project_revisions (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid NOT NULL DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  source_generation integer NOT NULL,
  public_context boolean NOT NULL,
  documents jsonb NOT NULL,
  delivery text,
  published_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz
);
--> statement-breakpoint
CREATE INDEX public_project_workspace_idx ON public_project_revisions(workspace_id, sequence);
--> statement-breakpoint
CREATE UNIQUE INDEX public_project_active_idx ON public_project_revisions(project_id) WHERE withdrawn_at IS NULL;
