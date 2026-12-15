ALTER TABLE personal_runners ADD COLUMN worktree boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE personal_runner_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  runner_id uuid NOT NULL REFERENCES personal_runners(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE NULLS NOT DISTINCT (workspace_id, runner_id, user_id)
);
--> statement-breakpoint
CREATE TABLE personal_runner_preferences (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  runner_id uuid NOT NULL,
  thread_id uuid UNIQUE,
  expires_at timestamptz,
  PRIMARY KEY (workspace_id, user_id)
);
