ALTER TABLE document_suggestions
  ADD COLUMN id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  ADD COLUMN reviewer_id uuid REFERENCES users(id),
  ADD COLUMN publisher_id uuid REFERENCES users(id),
  ADD COLUMN accepted_change jsonb,
  ADD COLUMN reviewed_head uuid,
  ADD COLUMN feedback text;
--> statement-breakpoint
CREATE UNIQUE INDEX suggestion_operation_idx ON document_suggestions ((accepted_change->>'requestId'));
