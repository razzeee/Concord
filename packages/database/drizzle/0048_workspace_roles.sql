ALTER TABLE "workspace_memberships" ALTER COLUMN "role" SET DATA TYPE text;--> statement-breakpoint
UPDATE "workspace_memberships" SET "role" = CASE "role" WHEN 'owner' THEN 'admin' WHEN 'product_contributor' THEN 'product_owner' WHEN 'reviewer' THEN 'engineer' ELSE "role" END;--> statement-breakpoint
DROP TYPE "public"."workspace_role";--> statement-breakpoint
CREATE TYPE "public"."workspace_role" AS ENUM('admin', 'product_owner', 'designer', 'engineer', 'viewer');--> statement-breakpoint
ALTER TABLE "workspace_memberships" ALTER COLUMN "role" SET DATA TYPE "public"."workspace_role" USING "role"::"public"."workspace_role";