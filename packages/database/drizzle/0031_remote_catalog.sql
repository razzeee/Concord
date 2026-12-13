CREATE TABLE "remote_connections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "endpoint" text NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  "status" text NOT NULL DEFAULT 'disabled',
  "checked_at" timestamptz,
  "encrypted_credential" text,
  "credential_ref" uuid,
  "rotated_at" timestamptz,
  "operations" jsonb NOT NULL DEFAULT '[]'::jsonb
);
