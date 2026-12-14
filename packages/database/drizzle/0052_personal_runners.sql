CREATE TABLE personal_runners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  public_key text NOT NULL UNIQUE,
  pairing_hash text UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  connection_id uuid,
  transport text,
  last_signed_at bigint NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX personal_runners_owner ON personal_runners (owner_id, expires_at);
