CREATE TABLE workbench_milestones (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  thread_id uuid REFERENCES interactive_threads(id) ON DELETE CASCADE,
  run_id uuid REFERENCES workspace_schedule_runs(id) ON DELETE CASCADE,
  state text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (num_nonnulls(thread_id, run_id) = 1)
);
--> statement-breakpoint
CREATE INDEX milestone_thread_idx ON workbench_milestones(thread_id, sequence);
--> statement-breakpoint
CREATE INDEX milestone_run_idx ON workbench_milestones(run_id, sequence);
--> statement-breakpoint
CREATE FUNCTION record_workbench_milestone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'interactive_threads' THEN
    INSERT INTO workbench_milestones(thread_id, state) VALUES (NEW.id, NEW.status);
    DELETE FROM workbench_milestones WHERE sequence IN (
      SELECT sequence FROM workbench_milestones WHERE thread_id = NEW.id
      ORDER BY sequence DESC OFFSET 100
    );
  ELSE
    INSERT INTO workbench_milestones(run_id, state) VALUES (NEW.id, NEW.status);
    DELETE FROM workbench_milestones WHERE sequence IN (
      SELECT sequence FROM workbench_milestones WHERE run_id = NEW.id
      ORDER BY sequence DESC OFFSET 100
    );
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER thread_milestone AFTER INSERT OR UPDATE OF status ON interactive_threads
FOR EACH ROW EXECUTE FUNCTION record_workbench_milestone();
--> statement-breakpoint
CREATE TRIGGER run_milestone AFTER INSERT OR UPDATE OF status ON workspace_schedule_runs
FOR EACH ROW EXECUTE FUNCTION record_workbench_milestone();
--> statement-breakpoint
INSERT INTO workbench_milestones(thread_id, state, occurred_at)
SELECT id, status, updated_at FROM interactive_threads;
--> statement-breakpoint
INSERT INTO workbench_milestones(run_id, state, occurred_at)
SELECT id, status, updated_at FROM workspace_schedule_runs;
