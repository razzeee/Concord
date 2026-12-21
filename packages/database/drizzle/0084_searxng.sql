UPDATE "web_search_settings"
SET "provider" = NULL, "version" = "version" + 1
WHERE "provider" = 'tavily';
--> statement-breakpoint
ALTER TABLE "web_search_settings"
  DROP COLUMN "encrypted_credential",
  DROP COLUMN "credential_ref",
  DROP COLUMN "rotated_at";
--> statement-breakpoint
UPDATE "workspace_schedules"
SET
  "disclosures" = jsonb_path_query_array("disclosures", '$[*] ? (@.name != "web_search")'),
  "disclosure_version" = "disclosure_version" + 1
WHERE "disclosures" @> '[{"name":"web_search"}]';
