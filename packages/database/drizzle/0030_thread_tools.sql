ALTER TABLE interactive_threads
  ADD COLUMN disabled_tools text[] NOT NULL DEFAULT '{}',
  ADD COLUMN tool_version integer NOT NULL DEFAULT 0,
  ADD COLUMN tools_changed_by uuid REFERENCES users(id) ON DELETE SET NULL;
