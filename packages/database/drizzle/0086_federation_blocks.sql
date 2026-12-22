CREATE TABLE federation_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('actor', 'domain')),
  target text NOT NULL,
  UNIQUE NULLS NOT DISTINCT (workspace_id, kind, target)
);
--> statement-breakpoint
CREATE INDEX audit_federation_blocks_idx ON audit_events (target_type, workspace_id, id)
  WHERE target_type IN ('workspace_federation_block', 'installation_federation_block');
