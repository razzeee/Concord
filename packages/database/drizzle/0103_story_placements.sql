ALTER TABLE story_priorities ADD COLUMN previous_version uuid;
--> statement-breakpoint
CREATE FUNCTION remember_story_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.previous_version := CASE WHEN NEW.status <> OLD.status THEN OLD.version END;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER remember_story_move BEFORE UPDATE ON story_priorities
  FOR EACH ROW WHEN (NEW.version <> OLD.version)
  EXECUTE FUNCTION remember_story_move();
--> statement-breakpoint
CREATE FUNCTION apply_story_placement(source uuid, story text, destination text, actor uuid, placement jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  origin integer;
  target integer;
BEGIN
  SELECT position INTO origin FROM story_priorities
    WHERE connection_id = source AND story_id = story AND status = destination
      AND previous_version = (placement->>'version')::uuid;
  IF origin IS NULL THEN RETURN; END IF;
  target := 1;
  IF placement ? 'anchor' THEN
    SELECT position + (placement->>'side' = 'after')::integer - (position > origin)::integer
    INTO target FROM story_priorities
      WHERE connection_id = source AND story_id = placement->>'anchor'
        AND version = (placement->>'anchorVersion')::uuid;
    IF target IS NULL THEN RETURN; END IF;
  END IF;
  UPDATE story_priorities SET
    position = CASE WHEN story_id = story THEN target
                    WHEN origin < target THEN position - 1 ELSE position + 1 END,
    version = CASE WHEN story_id = story THEN (placement->>'acceptedVersion')::uuid ELSE version END,
    actor_id = CASE WHEN story_id = story THEN actor ELSE actor_id END
    WHERE connection_id = source AND position BETWEEN least(origin,target) AND greatest(origin,target);
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION on_context_index_promoted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_story_priorities(NEW.connection_id, NEW.id);
  PERFORM apply_story_placement(NEW.connection_id, target_id, metadata->>'to', actor_id, metadata->'placement')
    FROM audit_events WHERE workspace_id = NEW.workspace_id AND action = 'story.delivery'
      AND metadata->>'connectionId' = NEW.connection_id::text AND metadata->>'revision' = NEW.revision
      AND metadata ? 'placement';
  PERFORM apply_story_placement(NEW.connection_id, metadata#>>'{delivery,storyId}',
    metadata#>>'{delivery,event,to}', (metadata#>>'{delivery,actorId}')::uuid, metadata#>'{delivery,placement}')
    FROM audit_events WHERE workspace_id = NEW.workspace_id AND target_id = NEW.connection_id::text
      AND action = 'story.delivery_reviewed' AND metadata->>'mergeRevision' = NEW.revision
      AND metadata->'delivery' ? 'placement';
  RETURN NEW;
END;
$$;
