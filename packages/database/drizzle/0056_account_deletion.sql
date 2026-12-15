ALTER TABLE users ADD COLUMN deleted_at timestamptz,
  ADD CONSTRAINT deleted_user_inactive CHECK (deleted_at IS NULL OR
    (deactivated_at IS NOT NULL AND name = 'Ghost' AND avatar_data_url IS NULL
     AND password_hash IS NULL AND NOT is_administrator));
--> statement-breakpoint
ALTER TABLE workbench_search_entries ADD COLUMN author_id uuid;
--> statement-breakpoint
DELETE FROM workbench_search_state;
