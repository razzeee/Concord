CREATE TABLE github_sign_in_identities (
  subject text PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE github_sign_in_attempts (
  cookie_hash text PRIMARY KEY,
  state_hash text NOT NULL,
  session_id uuid REFERENCES sessions(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX github_sign_in_expiry ON github_sign_in_attempts(expires_at);
