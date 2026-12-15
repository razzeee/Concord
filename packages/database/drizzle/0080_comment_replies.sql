ALTER TABLE story_comments ADD COLUMN reply_to uuid REFERENCES story_comments(id) ON DELETE SET NULL;
