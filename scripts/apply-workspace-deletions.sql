\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE latest_deletions (LIKE workspace_deletions INCLUDING ALL) ON COMMIT DROP;
\copy latest_deletions FROM pstdin WITH (FORMAT csv, HEADER MATCH)
DO $$
DECLARE
  unresolved uuid;
BEGIN
  SELECT d.workspace_id INTO unresolved
  FROM workspace_deletions d LEFT JOIN latest_deletions l USING (workspace_id)
  WHERE l.workspace_id IS NULL OR l.deleted_at < d.deleted_at
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Reconcile workspace % with the current deletion export before replay', unresolved;
  END IF;
END;
$$;
INSERT INTO workspace_deletions SELECT * FROM latest_deletions
ON CONFLICT (workspace_id) DO UPDATE
SET deleted_at=excluded.deleted_at, archived_at=excluded.archived_at
WHERE workspace_deletions.deleted_at < excluded.deleted_at;
UPDATE workspaces w SET archived_at=d.deleted_at
FROM workspace_deletions d WHERE d.workspace_id=w.id;
DELETE FROM workspace_invitations i USING workspace_deletions d
WHERE i.workspace_id=d.workspace_id;
COMMIT;
