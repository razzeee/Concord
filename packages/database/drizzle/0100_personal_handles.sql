DO $$
DECLARE
  account record;
  stem text;
  suffix text;
BEGIN
  FOR account IN
    SELECT id, split_part(email, '@', 1) AS local_part
    FROM users u
    WHERE deleted_at IS NULL
      AND NOT EXISTS (SELECT FROM federation_handles WHERE user_id = u.id)
    ORDER BY created_at, id
  LOOP
    stem := trim(both '_' from regexp_replace(
      lower(account.local_part COLLATE "C"), '[^a-z0-9_]+', '_', 'g'
    ));
    IF stem = '' THEN
      stem := 'member';
    END IF;
    suffix := '';
    LOOP
      INSERT INTO federation_handles
        (handle, origin, user_id, personal_actor_id, enabled, signing_key_encrypted)
      VALUES
        (left(stem, 30 - length(suffix)) || suffix,
         current_setting('werkli.web_origin'), account.id, gen_random_uuid(), false, '')
      ON CONFLICT (handle) DO NOTHING;
      EXIT WHEN FOUND;
      suffix := CASE WHEN suffix = '' THEN '1' ELSE (suffix::bigint + 1)::text END;
    END LOOP;
  END LOOP;
END $$;
