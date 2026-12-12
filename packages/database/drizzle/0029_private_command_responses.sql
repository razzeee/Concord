CREATE TABLE private_command_responses (
  command_id uuid PRIMARY KEY REFERENCES command_requests(id) ON DELETE CASCADE,
  ciphertext text NOT NULL
);
--> statement-breakpoint
CREATE FUNCTION discard_private_command_response() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM private_command_responses WHERE command_id = NEW.id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER discard_private_command_response AFTER UPDATE OF status ON command_requests
FOR EACH ROW WHEN (OLD.private_request IS NOT NULL AND NEW.status NOT IN ('execution_queued', 'running'))
EXECUTE FUNCTION discard_private_command_response();
