CREATE TABLE workspace_follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor text NOT NULL,
  activity text NOT NULL,
  inbox text NOT NULL,
  active boolean NOT NULL,
  accepted boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, actor, activity)
);
--> statement-breakpoint
CREATE UNIQUE INDEX workspace_follows_active ON workspace_follows (workspace_id, actor) WHERE active;
--> statement-breakpoint
CREATE INDEX workspace_follows_pending ON workspace_follows (next_attempt) WHERE active AND NOT accepted;
