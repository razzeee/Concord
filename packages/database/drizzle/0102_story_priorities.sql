CREATE TABLE story_priorities (
  connection_id uuid NOT NULL REFERENCES repository_connections(id) ON DELETE CASCADE,
  story_id text NOT NULL,
  status text NOT NULL,
  position integer NOT NULL,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (connection_id, story_id),
  UNIQUE (connection_id, position) DEFERRABLE INITIALLY DEFERRED
);
--> statement-breakpoint
CREATE FUNCTION sync_story_priorities(source uuid, run uuid) RETURNS void
LANGUAGE sql AS $$
  DELETE FROM story_priorities p
  WHERE connection_id = source AND NOT EXISTS (
    SELECT FROM indexed_context_artifacts
    WHERE run_id = run AND authoritative AND type = 'story' AND stable_id = p.story_id
  );
  WITH stories AS (
    SELECT stable_id, path, COALESCE(properties #>> '{delivery,status}', 'not-started') AS status
    FROM indexed_context_artifacts
    WHERE run_id = run AND authoritative AND type = 'story' AND stable_id IS NOT NULL
  )
  INSERT INTO story_priorities AS old (connection_id, story_id, status, position)
  SELECT source, s.stable_id, s.status, row_number() OVER (
    ORDER BY (p.status <> s.status) DESC NULLS LAST, p.position, s.path
  )
  FROM stories s LEFT JOIN story_priorities p
    ON p.connection_id = source AND p.story_id = s.stable_id
  ON CONFLICT (connection_id, story_id) DO UPDATE SET
    status = excluded.status,
    position = excluded.position,
    version = CASE WHEN old.status = excluded.status THEN old.version ELSE gen_random_uuid() END,
    actor_id = CASE WHEN old.status = excluded.status THEN old.actor_id END
  WHERE (old.status, old.position) <> (excluded.status, excluded.position);
$$;
--> statement-breakpoint
SELECT sync_story_priorities(connection_id, id) FROM context_index_runs WHERE current;
--> statement-breakpoint
CREATE FUNCTION on_context_index_promoted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_story_priorities(NEW.connection_id, NEW.id);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER promote_story_priorities AFTER UPDATE OF current ON context_index_runs
  FOR EACH ROW WHEN (NEW.current AND NOT OLD.current)
  EXECUTE FUNCTION on_context_index_promoted();
