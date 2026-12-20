\set ON_ERROR_STOP on
DO $$
BEGIN
  IF current_database() <> 'postgres' OR current_user <> 'concord'
     OR NOT EXISTS (SELECT FROM pg_database WHERE datname = 'concord')
     OR EXISTS (SELECT FROM pg_database WHERE datname = 'werkli')
     OR EXISTS (SELECT FROM pg_roles WHERE rolname = 'werkli')
     OR NOT EXISTS (SELECT FROM pg_authid WHERE rolname = 'concord' AND rolpassword LIKE 'SCRAM-SHA-256$%')
  THEN
    RAISE EXCEPTION 'Expected the original Concord database and a SCRAM password';
  END IF;
END $$;
CREATE ROLE werkli_cutover LOGIN SUPERUSER;
\connect postgres werkli_cutover
BEGIN;
ALTER DATABASE concord RENAME TO werkli;
ALTER ROLE concord RENAME TO werkli;
COMMIT;
\connect werkli werkli
DROP ROLE werkli_cutover;
