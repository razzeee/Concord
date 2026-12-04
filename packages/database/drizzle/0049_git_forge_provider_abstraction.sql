ALTER TABLE "forgejo_connections" ADD COLUMN "provider" text DEFAULT 'forgejo' NOT NULL;--> statement-breakpoint
ALTER TABLE "forgejo_connections" ADD CONSTRAINT "forgejo_connection_provider_valid" CHECK ("provider" in ('forgejo'));--> statement-breakpoint
ALTER TABLE "forgejo_webhook_deliveries" ADD COLUMN "event_kind" text;--> statement-breakpoint
ALTER TABLE "forgejo_webhook_deliveries" ADD COLUMN "repository_id" text;--> statement-breakpoint
ALTER TABLE "forgejo_webhook_deliveries" ADD COLUMN "ref" text;--> statement-breakpoint
ALTER TABLE "forgejo_webhook_deliveries" ADD COLUMN "before_revision" text;--> statement-breakpoint
ALTER TABLE "forgejo_webhook_deliveries" ADD COLUMN "after_revision" text;--> statement-breakpoint
UPDATE "forgejo_webhook_deliveries"
SET "event_kind" = CASE "event"
  WHEN 'ping' THEN 'ping'
  WHEN 'push' THEN 'push'
  WHEN 'create' THEN 'branch_created'
  WHEN 'delete' THEN 'branch_deleted'
  WHEN 'pull_request' THEN 'pull_request'
  WHEN 'pull_request_approved' THEN 'pull_request_review'
  WHEN 'pull_request_rejected' THEN 'pull_request_review'
  ELSE 'unsupported'
END
WHERE "event_kind" IS NULL;--> statement-breakpoint
UPDATE "forgejo_webhook_deliveries"
SET
  "repository_id" = "raw_body"::jsonb -> 'repository' ->> 'id',
  "ref" = "raw_body"::jsonb ->> 'ref',
  "before_revision" = "raw_body"::jsonb ->> 'before',
  "after_revision" = "raw_body"::jsonb ->> 'after'
WHERE "status" = 'processed'
  AND "event_kind" = 'push'
  AND "repository_id" IS NULL;--> statement-breakpoint
CREATE INDEX "forgejo_webhook_delivery_push_lookup_idx" ON "forgejo_webhook_deliveries" USING btree ("connection_id","event_kind","status","repository_id","ref","after_revision");
