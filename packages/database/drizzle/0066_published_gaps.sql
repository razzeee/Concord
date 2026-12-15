CREATE TABLE gap_scans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requested_by_user_id uuid NOT NULL REFERENCES users(id),
  run_id uuid NOT NULL REFERENCES context_index_runs(id) ON DELETE CASCADE,
  source_generation integer NOT NULL,
  capabilities text[] NOT NULL,
  scope text NOT NULL DEFAULT 'published',
  status text NOT NULL DEFAULT 'queued',
  story_count integer,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
--> statement-breakpoint
CREATE TABLE gaps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  subject text NOT NULL,
  discrepancy text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  CONSTRAINT gap_identity UNIQUE(workspace_id, subject, discrepancy)
);
--> statement-breakpoint
CREATE TABLE gap_evidence (
  gap_id uuid NOT NULL REFERENCES gaps(id) ON DELETE CASCADE,
  scan_id uuid NOT NULL REFERENCES gap_scans(id) ON DELETE CASCADE,
  artifact_id uuid NOT NULL REFERENCES indexed_context_artifacts(id) ON DELETE CASCADE,
  quote text NOT NULL,
  reason text NOT NULL,
  PRIMARY KEY(gap_id, scan_id)
);
