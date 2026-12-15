ALTER TABLE indexed_context_artifacts
  ADD COLUMN story_created_at timestamptz,
  ADD COLUMN story_updated_at timestamptz;
