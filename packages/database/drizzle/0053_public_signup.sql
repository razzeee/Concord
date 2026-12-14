ALTER TABLE registration_policy DROP CONSTRAINT registration_policy_mode_check,
  ADD CONSTRAINT registration_policy_mode_check CHECK (mode IN ('closed', 'invitation-only', 'public'));
--> statement-breakpoint
CREATE TABLE signup_policy (
  singleton integer PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
  paused boolean NOT NULL DEFAULT false,
  deployment_mode text,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
--> statement-breakpoint
INSERT INTO signup_policy DEFAULT VALUES;
--> statement-breakpoint
CREATE TABLE signup_verifications (
  token_hash text PRIMARY KEY,
  email text NOT NULL,
  version text NOT NULL,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
ALTER TABLE oidc_login_attempts ADD COLUMN signup_version text;
