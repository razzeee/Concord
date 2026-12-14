CREATE TABLE workspace_deletions (
  workspace_id uuid PRIMARY KEY,
  deleted_at timestamptz NOT NULL,
  archived_at timestamptz
);
--> statement-breakpoint
CREATE FUNCTION purge_deleted_workspaces(cutoff timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  expired uuid;
BEGIN
  FOR expired IN
    SELECT d.workspace_id FROM workspace_deletions d JOIN workspaces w ON w.id=d.workspace_id
    WHERE d.deleted_at <= cutoff - interval '720 hours' ORDER BY d.workspace_id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtext('workspace:' || expired));
    IF EXISTS (SELECT FROM workspace_deletions WHERE workspace_id=expired
               AND deleted_at <= cutoff - interval '720 hours') THEN
      DELETE FROM job_outbox WHERE payload->>'workspaceId'=expired::text;
      DELETE FROM workspaces WHERE id=expired;
    END IF;
  END LOOP;
END;
$$;
