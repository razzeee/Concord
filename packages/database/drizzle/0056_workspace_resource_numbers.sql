ALTER TABLE "context_drafts" ADD COLUMN "number" integer;--> statement-breakpoint
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY created_at, id) AS n
  FROM "context_drafts"
)
UPDATE "context_drafts" SET "number" = numbered.n FROM numbered WHERE "context_drafts".id = numbered.id;--> statement-breakpoint
ALTER TABLE "context_drafts" ALTER COLUMN "number" SET NOT NULL, ALTER COLUMN "number" SET DEFAULT 0;--> statement-breakpoint
CREATE UNIQUE INDEX "context_drafts_workspace_number_unique" ON "context_drafts" USING btree ("workspace_id","number");--> statement-breakpoint
ALTER TABLE "context_drafts" ADD CONSTRAINT "context_drafts_number_positive" CHECK ("number" > 0);--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD COLUMN "number" integer;--> statement-breakpoint
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY created_at, id) AS n
  FROM "analysis_sessions"
)
UPDATE "analysis_sessions" SET "number" = numbered.n FROM numbered WHERE "analysis_sessions".id = numbered.id;--> statement-breakpoint
ALTER TABLE "analysis_sessions" ALTER COLUMN "number" SET NOT NULL, ALTER COLUMN "number" SET DEFAULT 0;--> statement-breakpoint
CREATE UNIQUE INDEX "analysis_sessions_workspace_number_unique" ON "analysis_sessions" USING btree ("workspace_id","number");--> statement-breakpoint
ALTER TABLE "analysis_sessions" ADD CONSTRAINT "analysis_sessions_number_positive" CHECK ("number" > 0);--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "number" integer;--> statement-breakpoint
WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY created_at, id) AS n
  FROM "interactive_threads"
)
UPDATE "interactive_threads" SET "number" = numbered.n FROM numbered WHERE "interactive_threads".id = numbered.id;--> statement-breakpoint
ALTER TABLE "interactive_threads" ALTER COLUMN "number" SET NOT NULL, ALTER COLUMN "number" SET DEFAULT 0;--> statement-breakpoint
CREATE UNIQUE INDEX "interactive_threads_workspace_number_unique" ON "interactive_threads" USING btree ("workspace_id","number");--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD CONSTRAINT "interactive_threads_number_positive" CHECK ("number" > 0);--> statement-breakpoint
CREATE OR REPLACE FUNCTION assign_workspace_resource_number() RETURNS trigger AS $$
BEGIN
  IF NEW.number IS NULL OR NEW.number <= 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_NAME || ':' || NEW.workspace_id::text));
    EXECUTE format('SELECT COALESCE(MAX(number), 0) + 1 FROM %I WHERE workspace_id = $1', TG_TABLE_NAME)
      INTO NEW.number
      USING NEW.workspace_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER context_drafts_assign_number BEFORE INSERT ON "context_drafts" FOR EACH ROW EXECUTE FUNCTION assign_workspace_resource_number();--> statement-breakpoint
CREATE TRIGGER analysis_sessions_assign_number BEFORE INSERT ON "analysis_sessions" FOR EACH ROW EXECUTE FUNCTION assign_workspace_resource_number();--> statement-breakpoint
CREATE TRIGGER interactive_threads_assign_number BEFORE INSERT ON "interactive_threads" FOR EACH ROW EXECUTE FUNCTION assign_workspace_resource_number();
