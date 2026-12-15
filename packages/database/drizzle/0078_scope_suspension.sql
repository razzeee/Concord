ALTER TABLE organizations ADD COLUMN suspended boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE workspaces ADD COLUMN suspended boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE VIEW blocked_workspaces AS
  SELECT workspace_id FROM workspace_deletions
  UNION ALL
  SELECT id FROM workspaces WHERE suspended
  UNION ALL
  SELECT o.workspace_id FROM workspace_owners o
    JOIN organizations org ON org.id = o.organization_id WHERE org.suspended;
