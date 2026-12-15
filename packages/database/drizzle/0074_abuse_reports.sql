CREATE TABLE abuse_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES users(id),
  target text NOT NULL CHECK (target IN ('account', 'workspace', 'contribution')),
  target_id uuid NOT NULL,
  revision uuid NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decision jsonb
);
