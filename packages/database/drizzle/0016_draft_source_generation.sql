ALTER TABLE "context_drafts" ADD COLUMN "base_source_generation" integer;--> statement-breakpoint
UPDATE context_drafts AS draft
SET base_source_generation = repo.source_generation
FROM repository_connections AS repo
WHERE draft.connection_id = repo.id
  AND draft.base_generation = repo.generation
  AND repo.pending_url IS NULL
  AND repo.deleted_at IS NULL;
