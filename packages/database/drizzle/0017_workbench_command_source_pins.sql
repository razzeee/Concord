ALTER TABLE "analysis_sessions" ADD COLUMN "workbench_command" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "repository_connections" ADD COLUMN "refresh_generation" integer;
--> statement-breakpoint
UPDATE analysis_sessions AS session
SET workbench_command = true
FROM command_requests AS command
WHERE command.workspace_id = session.workspace_id
  AND command.analysis_session_id = session.id
  AND command.workbench_capture IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mark_analysis_sessions_stale_from_repository_connection()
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
      OLD.deleted_at IS DISTINCT FROM NEW.deleted_at
      OR source.source_generation IS DISTINCT FROM NEW.source_generation
      OR CASE WHEN session.workbench_command AND source.kind = 'code' THEN
        NEW.pending_url IS NOT NULL
        OR (NEW.status = 'stale' AND NEW.refresh_generation IS DISTINCT FROM NEW.generation)
        OR NEW.status NOT IN ('current', 'stale')
      ELSE
        OLD.status IS DISTINCT FROM NEW.status
        OR source.revision IS DISTINCT FROM NEW.current_revision
      END
    );
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER repository_connection_stales_analysis_sessions
AFTER UPDATE OF status, source_generation, current_revision, deleted_at, pending_url, generation, refresh_generation OR DELETE
ON repository_connections
FOR EACH ROW
EXECUTE FUNCTION mark_analysis_sessions_stale_from_repository_connection();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mark_analysis_sessions_stale_from_application_index()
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
      AND session.stale_at IS NULL
      AND NOT session.workbench_command;
  END IF;
  RETURN NEW;
END;
$$;
