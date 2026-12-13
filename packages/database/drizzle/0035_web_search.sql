CREATE TABLE "web_search_settings" (
  "workspace_id" uuid PRIMARY KEY REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "version" integer NOT NULL,
  "provider" text,
  "encrypted_credential" text,
  "credential_ref" uuid,
  "rotated_at" timestamptz
);
