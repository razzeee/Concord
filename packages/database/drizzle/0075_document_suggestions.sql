CREATE TABLE suggestion_policies (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('disabled', 'first-post', 'review-all', 'immediate'))
);
--> statement-breakpoint
CREATE TABLE document_suggestions (
  revision uuid NOT NULL REFERENCES public_story_revisions(id) ON DELETE CASCADE,
  contributor_id uuid NOT NULL REFERENCES users(id),
  version integer NOT NULL,
  status text NOT NULL,
  text text NOT NULL,
  posted boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (revision, contributor_id, version)
);
