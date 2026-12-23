CREATE TABLE linked_review_leases (
  operation text PRIMARY KEY,
  owner uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
