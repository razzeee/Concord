ALTER TABLE personal_runners
  ADD COLUMN settings jsonb,
  ADD COLUMN reservations jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN failures jsonb NOT NULL DEFAULT '[]';
