CREATE FUNCTION reviewed_story_status_revision(source uuid, receipt jsonb)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(reviewed_story_revision(source, receipt), (
    SELECT i.revision FROM context_index_runs i
    JOIN context_promotions p ON p.run_id=i.id
      AND p.source_generation=coalesce((receipt->>'sourceGeneration')::integer, 1)
    JOIN indexed_context_artifacts s ON s.run_id=i.id
      AND s.authoritative AND s.type='story' AND s.stable_id=receipt#>>'{delivery,storyId}'
    WHERE NOT (receipt ? 'superseded')
      AND receipt#>>'{delivery,event,from}' <> receipt#>>'{delivery,event,to}'
      AND i.connection_id=source AND i.status='completed'
      AND i.revision=indexed_review_revision(source, receipt)
      AND s.properties#>>'{delivery,status}'=receipt#>>'{delivery,event,to}'
      AND s.story_review_status_revision IS NULL
      AND s.story_status_revision=receipt->>'mergeRevision'
      AND s.story_assignment_history @> jsonb_build_array(jsonb_build_object('revision',receipt->>'mergeRevision'))
    LIMIT 1
  ))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION reconcile_story_placements(source uuid, workspace uuid, revision text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  move record;
BEGIN
  FOR move IN
    WITH proposals AS (
      SELECT id, target_id AS story, actor_id AS actor, metadata AS event,
        metadata->'placement' AS placement, metadata->>'revision' AS accepted
      FROM audit_events WHERE workspace_id = workspace AND action = 'story.delivery'
        AND metadata->>'connectionId' = source::text AND metadata ? 'placement'
        AND coalesce((metadata->>'sourceGeneration')::integer, 1) =
          (SELECT source_generation FROM repository_connections WHERE id = source)
      UNION ALL
      SELECT id, metadata#>>'{delivery,storyId}', (metadata#>>'{delivery,actorId}')::uuid,
        metadata#>'{delivery,event}', metadata#>'{delivery,placement}', metadata->>'mergeRevision'
      FROM audit_events WHERE workspace_id = workspace AND target_id = source::text
        AND action = 'story.delivery_reviewed' AND metadata->>'mergeRevision' IS NOT NULL
        AND metadata->'delivery' ? 'placement'
        AND coalesce((metadata->>'sourceGeneration')::integer, 1) =
          (SELECT source_generation FROM repository_connections WHERE id = source)
        AND reviewed_story_status_revision(source, metadata) IS NOT NULL
    )
    SELECT DISTINCT ON (story) proposals.*, p.status
    FROM proposals JOIN story_priorities p ON p.connection_id = source AND p.story_id = story
    WHERE p.status = event->>'to'
      AND (accepted = revision OR EXISTS (
        SELECT FROM context_index_runs i JOIN indexed_context_artifacts s ON s.run_id=i.id
        WHERE i.connection_id=source AND i.current AND s.authoritative AND s.type='story'
          AND s.stable_id=story AND (
            coalesce(s.story_decision_revision,s.story_revision)=accepted
            OR (event->>'from' <> event->>'to' AND s.story_review_status_revision IS NULL
              AND s.story_status_revision=accepted))))
      AND (p.previous_version = (placement->>'version')::uuid OR accepted = revision)
      AND p.version <> (placement->>'acceptedVersion')::uuid
      AND NOT EXISTS (SELECT FROM story_placement_results r WHERE r.connection_id = source
        AND r.story_id = story AND r.requested_version = (placement->>'acceptedVersion')::uuid)
    ORDER BY story, (accepted = revision) DESC, id DESC
  LOOP
    PERFORM apply_story_placement(source, move.story, move.status, move.actor, move.placement);
    INSERT INTO story_placement_results
      SELECT source, move.story, (move.placement->>'acceptedVersion')::uuid, revision,
        move.accepted, version = (move.placement->>'acceptedVersion')::uuid
      FROM story_priorities WHERE connection_id = source AND story_id = move.story
      ON CONFLICT (connection_id, story_id) DO UPDATE SET
        requested_version = excluded.requested_version, indexed_revision = excluded.indexed_revision,
        accepted_revision = excluded.accepted_revision, applied = excluded.applied;
  END LOOP;
END;
$$;
