ALTER TABLE workspace_schedules ADD COLUMN webhook_approval text, ADD COLUMN webhook_rejected_at timestamptz;
ALTER TABLE workspace_schedule_runs ADD COLUMN webhook_input text, ADD COLUMN webhook_version integer;
CREATE TABLE webhook_receipts (
  schedule_id uuid NOT NULL REFERENCES workspace_schedules(id) ON DELETE CASCADE,
  delivery_id text NOT NULL,
  digest text NOT NULL,
  outcome text NOT NULL,
  reason text,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (schedule_id, delivery_id)
);
CREATE INDEX webhook_receipts_recent ON webhook_receipts(schedule_id, received_at);
