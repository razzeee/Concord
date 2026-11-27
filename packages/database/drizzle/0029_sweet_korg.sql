ALTER TABLE "workspace_agent_skills" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "workspace_agent_skills" ADD COLUMN "source_type" text;--> statement-breakpoint
ALTER TABLE "workspace_agent_skills" ADD COLUMN "skill_path" text;--> statement-breakpoint
ALTER TABLE "workspace_agent_skills" ADD COLUMN "computed_hash" text;--> statement-breakpoint
ALTER TABLE "workspace_agent_skills" ADD COLUMN "synced_at" timestamp with time zone;