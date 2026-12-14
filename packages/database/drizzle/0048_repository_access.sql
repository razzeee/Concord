ALTER TABLE context_drafts ADD COLUMN independently_authored boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE personal_git_accounts (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  base_url text NOT NULL,
  account_id bigint NOT NULL,
  credential_encrypted text NOT NULL,
  PRIMARY KEY (workspace_id, user_id, provider, base_url),
  UNIQUE (workspace_id, provider, base_url, account_id)
);
--> statement-breakpoint
CREATE TABLE repository_access_sources (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url text NOT NULL,
  provider text NOT NULL,
  base_url text NOT NULL,
  external_repository_id bigint NOT NULL,
  PRIMARY KEY (workspace_id, url, provider, base_url, external_repository_id)
);
--> statement-breakpoint
CREATE TABLE legacy_repository_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url text NOT NULL,
  provider text NOT NULL,
  base_url text NOT NULL,
  external_repository_id bigint NOT NULL,
  UNIQUE (workspace_id, url, provider, base_url, external_repository_id)
);
--> statement-breakpoint
INSERT INTO legacy_repository_sources (workspace_id,url,provider,base_url,external_repository_id)
SELECT DISTINCT r.workspace_id, s.url, coalesce(f.provider, ''), coalesce(f.base_url, ''), coalesce(s.external_id, 0)
FROM repository_connections r
CROSS JOIN LATERAL (VALUES
  (r.url, r.git_forge_connection_id, r.external_repository_id, r.credential_encrypted, r.managed),
  (r.pending_url, r.pending_git_forge_connection_id, r.pending_external_repository_id, r.pending_credential_encrypted, false)
) AS s(url, forge_id, external_id, credential, managed)
LEFT JOIN git_forge_connections f ON f.id = s.forge_id AND f.workspace_id = r.workspace_id
WHERE s.url IS NOT NULL AND NOT s.managed AND NOT coalesce(f.managed, false);
--> statement-breakpoint
INSERT INTO legacy_repository_sources (workspace_id,url,provider,base_url,external_repository_id)
SELECT workspace_id, source_config->>'sourceUrl', '', '', 0
FROM workspace_imports
WHERE kind='code' AND source_config->>'sourceUrl' IS NOT NULL
  AND (credential_encrypted IS NOT NULL OR status='succeeded')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO legacy_repository_sources (workspace_id,url,provider,base_url,external_repository_id)
SELECT DISTINCT c.workspace_id, rev.url, '', '', 0
FROM repository_revisions rev JOIN repository_connections c ON c.id=rev.connection_id
WHERE NOT c.managed AND rev.url IS DISTINCT FROM c.url
  AND NOT EXISTS (SELECT 1 FROM legacy_repository_sources s WHERE s.workspace_id=c.workspace_id AND s.url=rev.url)
ON CONFLICT DO NOTHING;
