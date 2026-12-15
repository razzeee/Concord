ALTER TABLE ai_usage_calls
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN cache_read_tokens bigint,
  ADD COLUMN cache_write_tokens bigint,
  ADD COLUMN actor_id uuid,
  ADD COLUMN runner_id uuid,
  ADD COLUMN runner_grant_id uuid,
  ADD COLUMN reported_at timestamptz;
