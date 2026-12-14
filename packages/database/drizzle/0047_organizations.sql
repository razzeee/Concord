CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
);
--> statement-breakpoint
CREATE TABLE organization_memberships (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('member', 'admin', 'owner')),
  PRIMARY KEY (organization_id, user_id)
);
--> statement-breakpoint
CREATE INDEX organization_memberships_user ON organization_memberships(user_id);
--> statement-breakpoint
ALTER TABLE workspace_owners
  ALTER COLUMN user_id DROP NOT NULL,
  ADD COLUMN organization_id uuid REFERENCES organizations(id),
  ADD CONSTRAINT one_workspace_owner CHECK (num_nonnulls(user_id, organization_id) = 1);
--> statement-breakpoint
CREATE INDEX workspace_owners_organization ON workspace_owners(organization_id);
