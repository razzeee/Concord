CREATE TABLE reply_removals (
  object_uri text NOT NULL,
  recipient text NOT NULL,
  inbox text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  PRIMARY KEY (object_uri, recipient)
);
--> statement-breakpoint
CREATE INDEX pending_reply_removals ON reply_removals(user_id) WHERE status = 'pending';
--> statement-breakpoint
CREATE FUNCTION cancel_personal_sends() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE story_reply_deliveries SET status = 'cancelled'
  WHERE (comment_id, actor) IN (
    SELECT d.comment_id, d.actor FROM story_reply_deliveries d
    JOIN story_comments c ON c.id = d.comment_id
    WHERE c.grant_id = OLD.grant_id AND d.status IN ('pending', 'retrying')
    FOR UPDATE OF d SKIP LOCKED
  );
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER cancel_personal_sends AFTER DELETE ON federation_consents
  FOR EACH ROW EXECUTE FUNCTION cancel_personal_sends();
--> statement-breakpoint
CREATE TABLE reply_tombstones (
  identity_hash text PRIMARY KEY
);
