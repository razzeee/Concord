\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE latest_deletions (LIKE workspace_deletions INCLUDING ALL) ON COMMIT DROP;
\copy latest_deletions FROM pstdin WITH (FORMAT csv, HEADER MATCH)
INSERT INTO workspace_deletions SELECT * FROM latest_deletions
ON CONFLICT (workspace_id) DO UPDATE
SET deleted_at=excluded.deleted_at, archived_at=excluded.archived_at
WHERE workspace_deletions.deleted_at < excluded.deleted_at;
UPDATE workspaces w SET archived_at=d.deleted_at
FROM workspace_deletions d WHERE d.workspace_id=w.id;
DELETE FROM workspace_invitations i USING workspace_deletions d
WHERE i.workspace_id=d.workspace_id;
SELECT purge_deleted_workspaces();
COMMIT;
