CREATE TABLE federation_handles (
  handle text PRIMARY KEY CHECK (handle ~ '^[a-z0-9_]{1,30}$'),
  origin text NOT NULL,
  workspace_id uuid UNIQUE REFERENCES workspaces(id) ON DELETE SET NULL,
  enabled boolean NOT NULL,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  signing_key_encrypted text NOT NULL
);
