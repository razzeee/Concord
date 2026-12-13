ALTER TABLE "remote_connections"
  ADD COLUMN "repositories" jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN "profile_ids" uuid[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE "workspace_schedules"
  ADD COLUMN "disclosure_version" integer NOT NULL DEFAULT 0,
  ADD COLUMN "disclosures" jsonb NOT NULL DEFAULT '[]'::jsonb;
