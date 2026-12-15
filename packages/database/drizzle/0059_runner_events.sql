CREATE TABLE runner_events (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES interactive_threads(id) ON DELETE CASCADE,
  entry_id integer NOT NULL,
  runner_id uuid NOT NULL,
  model text NOT NULL,
  journal_identity text NOT NULL,
  prompt jsonb NOT NULL,
  accepted boolean NOT NULL DEFAULT false,
  result text,
  UNIQUE (thread_id, entry_id)
);
--> statement-breakpoint
CREATE TABLE workbench_question_history (
  thread_id uuid PRIMARY KEY REFERENCES interactive_threads(id) ON DELETE CASCADE,
  entry_id integer NOT NULL,
  journal_identity text NOT NULL,
  items jsonb NOT NULL
);
