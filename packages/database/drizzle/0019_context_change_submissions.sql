CREATE TABLE "context_change_submissions" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"draft_id" uuid NOT NULL,
	"draft_snapshot" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "context_change_submissions" ADD CONSTRAINT "context_change_submissions_draft_id_context_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."context_drafts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
INSERT INTO context_change_submissions (request_id, draft_id, draft_snapshot)
SELECT d.publication_operation_id, d.id,
  to_jsonb(d) || jsonb_build_object('last_saved_by_user_id',
    coalesce(j.payload->>'requestedByUserId', d.last_saved_by_user_id::text))
FROM context_drafts d
LEFT JOIN job_outbox j ON j.id = d.publication_operation_id
WHERE d.submission_hash IS NOT NULL AND d.publication_operation_id IS NOT NULL
  AND NOT d.review_input_only;
--> statement-breakpoint
CREATE FUNCTION record_context_change_submission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.submission_hash IS DISTINCT FROM NEW.submission_hash THEN
    INSERT INTO context_change_submissions (request_id, draft_id, draft_snapshot)
    VALUES (NEW.publication_operation_id, NEW.id, to_jsonb(NEW));
  ELSIF OLD.publication_operation_id = NEW.publication_operation_id AND
      (OLD.status = 'publishing' OR (OLD.status = 'reviewing' AND NEW.status = 'published')) THEN
    UPDATE context_change_submissions SET draft_snapshot = draft_snapshot || jsonb_build_object(
      'status', NEW.status, 'publication_error', NEW.publication_error,
      'branch_check_expires_at', NEW.branch_check_expires_at,
      'conflict_revision', NEW.conflict_revision, 'conflicts', NEW.conflicts,
      'branch', NEW.branch, 'published_revision', NEW.published_revision,
      'published_markdown', NEW.published_markdown, 'updated_at', NEW.updated_at)
    WHERE request_id = NEW.publication_operation_id;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER context_change_submission_receipt AFTER INSERT OR UPDATE ON context_drafts
FOR EACH ROW WHEN (NEW.submission_hash IS NOT NULL AND NEW.publication_operation_id IS NOT NULL AND NOT NEW.review_input_only)
EXECUTE FUNCTION record_context_change_submission();
