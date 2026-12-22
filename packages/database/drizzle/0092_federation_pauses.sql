CREATE TABLE federation_pauses (
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  version uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paused boolean NOT NULL,
  changed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE NULLS NOT DISTINCT (workspace_id)
);
--> statement-breakpoint
ALTER TABLE workspace_follows ADD COLUMN acceptance_cancelled boolean NOT NULL DEFAULT false;
