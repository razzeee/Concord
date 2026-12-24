CREATE TABLE context_promotions (
  run_id uuid NOT NULL REFERENCES context_index_runs ON DELETE CASCADE,
  source_generation integer NOT NULL,
  promoted_at timestamptz NOT NULL,
  PRIMARY KEY (run_id, source_generation)
);
--> statement-breakpoint
INSERT INTO context_promotions
SELECT i.id, min(r.source_generation), coalesce(i.completed_at, i.created_at)
FROM context_index_runs i
JOIN repository_revisions r ON r.connection_id = i.connection_id AND r.revision = i.revision
WHERE i.status = 'completed' AND (
  i.current OR NOT EXISTS (
    SELECT FROM context_drafts d WHERE d.connection_id = i.connection_id
      AND d.status = 'published' AND d.published_revision = i.revision
  ) OR EXISTS (
    SELECT FROM audit_events a WHERE a.workspace_id = i.workspace_id AND a.action = 'story.delivery'
      AND a.metadata->>'connectionId' = i.connection_id::text AND a.metadata->>'revision' = i.revision
      AND a.metadata->>'cause' = 'git'
  )
)
GROUP BY i.id HAVING min(r.source_generation) = max(r.source_generation);
--> statement-breakpoint
CREATE FUNCTION record_context_promotion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO context_promotions
    SELECT NEW.id, source_generation, clock_timestamp()
    FROM repository_connections WHERE id = NEW.connection_id
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER record_context_promotion AFTER UPDATE OF current ON context_index_runs
  FOR EACH ROW WHEN (NEW.current AND NOT OLD.current)
  EXECUTE FUNCTION record_context_promotion();
