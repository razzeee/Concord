ALTER TABLE personal_runners
  ADD COLUMN organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  ADD CONSTRAINT runner_owner CHECK (num_nonnulls(owner_id, organization_id) <= 1);
--> statement-breakpoint
CREATE INDEX runners_organization ON personal_runners (organization_id);
