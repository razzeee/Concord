ALTER TABLE git_forge_webhook_deliveries
  ADD COLUMN linked_review_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN linked_review_retry_at timestamptz DEFAULT now();
--> statement-breakpoint
CREATE INDEX linked_review_due ON git_forge_webhook_deliveries (linked_review_retry_at)
  WHERE linked_review_pending;
