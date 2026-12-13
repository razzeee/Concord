ALTER TABLE "workbench_watches" ADD COLUMN "updated_at" timestamptz NOT NULL DEFAULT now();
--> statement-breakpoint
UPDATE "workbench_watches" SET "updated_at" = "delivered_at" WHERE "delivered_at" IS NOT NULL;
