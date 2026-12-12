ALTER TABLE "context_drafts" ADD COLUMN "finding_sources" jsonb DEFAULT '[]'::jsonb NOT NULL;
