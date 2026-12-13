ALTER TABLE workspace_agent_profiles
  ADD COLUMN disabled_tools text[] NOT NULL DEFAULT '{}',
  ADD COLUMN tool_version integer NOT NULL DEFAULT 0,
  ADD COLUMN tools_changed_by uuid REFERENCES users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE interactive_threads ADD COLUMN tool_authorities jsonb NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE workspace_schedules ADD COLUMN tool_authorities jsonb NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE workspace_schedule_runs ADD COLUMN tool_authorities jsonb NOT NULL DEFAULT '[]';
--> statement-breakpoint
UPDATE interactive_threads child SET tool_authorities = jsonb_build_array(jsonb_build_object(
  'userId', child.created_by_user_id, 'threadId', parent.id,
  'profileId', parent.agent_profile_id, 'operation', 'start_workbench_thread'
)) FROM interactive_threads parent WHERE child.parent_thread_id = parent.id;
--> statement-breakpoint
UPDATE interactive_threads SET tool_authorities = jsonb_build_array(jsonb_build_object(
  'userId', created_by_user_id, 'profileId', agent_profile_id
)) WHERE started_by_schedule;
