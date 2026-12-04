CREATE TYPE "public"."workbench_permission_mode" AS ENUM('supervised', 'full_access');--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "permission_mode" "workbench_permission_mode" DEFAULT 'supervised' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "workbench_permission_mode" "workbench_permission_mode" DEFAULT 'supervised' NOT NULL;
