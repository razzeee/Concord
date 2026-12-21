ALTER TABLE federation_handles
  ADD COLUMN user_id uuid UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN personal_actor_id uuid UNIQUE,
  ADD CONSTRAINT federation_handle_owner CHECK (
    (personal_actor_id IS NULL AND user_id IS NULL)
    OR (personal_actor_id IS NOT NULL AND workspace_id IS NULL)
  );
--> statement-breakpoint
CREATE TABLE federation_consents (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  grant_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  PRIMARY KEY (user_id, workspace_id)
);
