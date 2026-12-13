CREATE TABLE workbench_pr_stacks (
  thread_id uuid PRIMARY KEY REFERENCES interactive_threads(id) ON DELETE CASCADE,
  version integer NOT NULL,
  connection_id uuid NOT NULL,
  source_generation integer NOT NULL,
  forge_id uuid NOT NULL,
  items jsonb NOT NULL
);
