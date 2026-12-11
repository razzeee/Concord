ALTER TABLE "code_review_findings" ADD COLUMN "decision_history" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "code_review_findings"
SET "decision_history" = jsonb_build_array(jsonb_build_object(
  'decision', "decision",
  'note', "decision_note",
  'actorId', "decided_by_user_id",
  'actorName', (SELECT "name" FROM "users" WHERE "id" = "decided_by_user_id"),
  'decidedAt', to_char("decided_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'inspectedRevision', NULL,
  'recheckRunId', NULL
))
WHERE "decided_at" IS NOT NULL OR "decision_note" IS NOT NULL;--> statement-breakpoint
WITH "events" AS (
  SELECT f."id" AS "finding_id", a."id", a."actor_id", a."created_at",
    a."metadata"->>'decision' AS "decision",
    u."name" AS "actor_name",
    a."id" = max(a."id") OVER (PARTITION BY f."id")
      AND a."metadata"->>'decision' = f."decision"::text
      AND (f."decision" = 'open' OR a."actor_id" IS NOT DISTINCT FROM f."decided_by_user_id")
      AS "matches_current",
    f."decision_note", f."decided_at"
  FROM "audit_events" a
  JOIN "code_review_findings" f
    ON a."workspace_id" = f."workspace_id" AND a."target_id" = f."id"::text
  LEFT JOIN "users" u ON u."id" = a."actor_id"
  WHERE a."action" = 'code_review.finding_decided'
    AND a."target_type" = 'code_review_finding'
    AND a."outcome" = 'succeeded'
    AND a."metadata"->>'decision' IN ('fixed', 'dismissed', 'open')
), "histories" AS (
  SELECT "finding_id", jsonb_agg(jsonb_build_object(
    'decision', "decision",
    'note', CASE WHEN "matches_current" THEN "decision_note" END,
    'actorId', "actor_id",
    'actorName', "actor_name",
    'decidedAt', to_char(
      (CASE WHEN "matches_current" THEN coalesce("decided_at", "created_at") ELSE "created_at" END)
      AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
    ),
    'inspectedRevision', NULL,
    'recheckRunId', NULL
  ) ORDER BY "id") AS "history",
  bool_or("matches_current") AS "includes_current"
  FROM "events"
  GROUP BY "finding_id"
)
UPDATE "code_review_findings" f
SET "decision_history" = histories."history" ||
  CASE WHEN histories."includes_current" THEN '[]'::jsonb ELSE f."decision_history" END
FROM "histories" histories
WHERE f."id" = histories."finding_id";--> statement-breakpoint
ALTER TABLE "interactive_threads" ADD COLUMN "review_handoff" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workbench_message_requests" ADD COLUMN "finding_id" uuid;--> statement-breakpoint
ALTER TABLE "workbench_message_requests" ADD CONSTRAINT "workbench_message_requests_finding_id_code_review_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."code_review_findings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workbench_message_finding_idx" ON "workbench_message_requests" USING btree ("finding_id");
