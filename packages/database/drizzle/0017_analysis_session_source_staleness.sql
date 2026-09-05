CREATE FUNCTION mark_analysis_sessions_stale_from_repository_connection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE analysis_sessions AS session
    SET stale_at = clock_timestamp()
    FROM analysis_session_sources AS source
    WHERE source.workspace_id = session.workspace_id
      AND source.analysis_session_id = session.id
      AND source.connection_id = OLD.id
      AND session.stale_at IS NULL;
    RETURN OLD;
  END IF;

  UPDATE analysis_sessions AS session
  SET stale_at = clock_timestamp()
  FROM analysis_session_sources AS source
  WHERE source.workspace_id = session.workspace_id
    AND source.analysis_session_id = session.id
    AND source.workspace_id = NEW.workspace_id
    AND source.connection_id = NEW.id
    AND session.stale_at IS NULL
    AND (
      OLD.status IS DISTINCT FROM NEW.status
      OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
      OR source.source_generation IS DISTINCT FROM NEW.source_generation
      OR source.revision IS DISTINCT FROM NEW.current_revision
    );
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER repository_connection_stales_analysis_sessions
AFTER UPDATE OF status, source_generation, current_revision, deleted_at OR DELETE
ON repository_connections
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_repository_connection();
