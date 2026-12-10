ALTER TABLE "story_browser_checks" ADD COLUMN "require_screenshot" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE story_browser_checks AS checks
SET require_screenshot = true
FROM command_requests AS commands
WHERE commands.id = checks.id
  AND commands.workspace_id = checks.workspace_id
  AND commands.request #>> '{command,arguments,2}' = 'required';
