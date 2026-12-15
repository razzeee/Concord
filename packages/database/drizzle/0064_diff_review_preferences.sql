ALTER TABLE users ADD COLUMN diff_preferences jsonb
  NOT NULL DEFAULT '{"layout":"unified","ignoreWhitespace":false,"minimizeComments":false,"compact":false,"wrap":false}'::jsonb;
--> statement-breakpoint
CREATE TABLE diff_files_seen (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comparison_key text NOT NULL,
  path_hash text NOT NULL,
  path text NOT NULL,
  PRIMARY KEY (user_id, comparison_key, path_hash)
);
