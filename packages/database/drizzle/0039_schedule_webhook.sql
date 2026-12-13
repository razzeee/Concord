ALTER TABLE "workspace_schedules"
  ADD COLUMN "webhook_version" integer DEFAULT 0 NOT NULL,
  ADD COLUMN "webhook_salt" text,
  ADD COLUMN "webhook_fields" jsonb DEFAULT '[]' NOT NULL,
  ADD COLUMN "webhook_preview" jsonb;
