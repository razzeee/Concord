CREATE FUNCTION mark_analysis_sessions_stale_from_repository_connection_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE analysis_sessions AS session
  SET stale_at = clock_timestamp()
  FROM analysis_session_sources AS source
  WHERE source.workspace_id = session.workspace_id
    AND source.analysis_session_id = session.id
    AND source.workspace_id = NEW.workspace_id
    AND source.availability = 'unavailable'
    AND source.connection_id IS NULL
    AND (
      (NEW.kind = 'context' AND source.kind = 'context')
      OR (NEW.kind = 'primary_application' AND source.kind = 'code')
    )
    AND session.stale_at IS NULL;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER repository_connection_insert_stales_analysis_sessions
AFTER INSERT
ON repository_connections
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_repository_connection_insert();--> statement-breakpoint
CREATE FUNCTION mark_analysis_sessions_stale_from_context_index()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'completed' AND NEW.current THEN
    UPDATE analysis_sessions AS session
    SET stale_at = clock_timestamp()
    FROM analysis_session_sources AS source
    WHERE source.workspace_id = session.workspace_id
      AND source.analysis_session_id = session.id
      AND source.kind = 'context'
      AND source.connection_id = NEW.connection_id
      AND (source.availability = 'unavailable' OR source.context_index_run_id IS DISTINCT FROM NEW.id)
      AND session.stale_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER context_index_stales_analysis_sessions
AFTER INSERT OR UPDATE OF status, current
ON context_index_runs
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_context_index();--> statement-breakpoint
CREATE FUNCTION mark_analysis_sessions_stale_from_application_index()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'completed' AND NEW.current THEN
    UPDATE analysis_sessions AS session
    SET stale_at = clock_timestamp()
    FROM analysis_session_sources AS source
    WHERE source.workspace_id = session.workspace_id
      AND source.analysis_session_id = session.id
      AND source.kind = 'code'
      AND source.connection_id = NEW.connection_id
      AND (source.availability = 'unavailable' OR source.application_index_run_id IS DISTINCT FROM NEW.id)
      AND session.stale_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER application_index_stales_analysis_sessions
AFTER INSERT OR UPDATE OF status, current
ON application_index_runs
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_application_index();
