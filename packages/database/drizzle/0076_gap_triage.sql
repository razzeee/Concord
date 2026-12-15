ALTER TABLE gaps ADD COLUMN activity jsonb NOT NULL DEFAULT '[]';
--> statement-breakpoint
CREATE TABLE gap_reports (
  gap_id uuid PRIMARY KEY REFERENCES gaps(id) ON DELETE CASCADE,
  artifact_id uuid NOT NULL REFERENCES indexed_context_artifacts(id) ON DELETE CASCADE,
  source_generation integer NOT NULL,
  quote text NOT NULL,
  reason text NOT NULL,
  assessment jsonb NOT NULL
);
