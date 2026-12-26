-- Refresh and password-reset tokens are stored as SHA-256. Sessions and reset
-- links issued earlier stay valid: the server hashes what the visitor sends.
UPDATE refresh_tokens
SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token !~ '^[0-9a-f]{64}$';

UPDATE users
SET reset_token = encode(sha256(convert_to(reset_token, 'UTF8')), 'hex')
WHERE reset_token IS NOT NULL AND reset_token !~ '^[0-9a-f]{64}$';

-- Default pictures were addressed by e-mail. The account id draws one as well.
UPDATE users
SET avatar = 'https://api.dicebear.com/7.x/avataaars/svg?seed=' || id::text
WHERE avatar LIKE 'https://api.dicebear.com/%'
  AND (position('%40' IN avatar) > 0 OR position('@' IN avatar) > 0);

UPDATE users
SET profile_json = jsonb_set(profile_json, '{avatar}', to_jsonb('https://api.dicebear.com/7.x/avataaars/svg?seed=' || id::text))
WHERE jsonb_typeof(profile_json) = 'object'
  AND profile_json ->> 'avatar' LIKE 'https://api.dicebear.com/%'
  AND (position('%40' IN profile_json ->> 'avatar') > 0 OR position('@' IN profile_json ->> 'avatar') > 0);

UPDATE messages
SET user_avatar = 'https://api.dicebear.com/7.x/avataaars/svg?seed=' || user_id::text
WHERE user_avatar LIKE 'https://api.dicebear.com/%'
  AND (position('%40' IN user_avatar) > 0 OR position('@' IN user_avatar) > 0);

UPDATE friend_invites
SET inviter_avatar = 'https://api.dicebear.com/7.x/avataaars/svg?seed=' || inviter_id::text
WHERE inviter_avatar LIKE 'https://api.dicebear.com/%'
  AND (position('%40' IN inviter_avatar) > 0 OR position('@' IN inviter_avatar) > 0);

-- Rows that outlived their account or trip go, and foreign keys keep it so.
-- Both schemas are covered: TEXT ids of a new installation, UUID ids of production.
DO $$
DECLARE
  link RECORD;
  parent_type TEXT;
  child_type TEXT;
BEGIN
  FOR link IN
    SELECT * FROM (VALUES
      ('friend_invites', 'inviter_id', 'users'),
      ('friendships', 'user_id', 'users'),
      ('friendships', 'friend_id', 'users'),
      ('trip_personal_budgets', 'user_id', 'users'),
      ('trip_personal_budgets', 'trip_id', 'trips')
    ) AS links(child, child_column, parent)
  LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f'
        AND c.conrelid = link.child::regclass
        AND c.confrelid = link.parent::regclass
        AND a.attname = link.child_column
    );

    EXECUTE format(
      'DELETE FROM %I AS child WHERE NOT EXISTS (SELECT 1 FROM %I AS parent WHERE parent.id::text = child.%I::text)',
      link.child, link.parent, link.child_column
    );

    SELECT pg_catalog.format_type(atttypid, atttypmod) INTO parent_type
    FROM pg_catalog.pg_attribute WHERE attrelid = link.parent::regclass AND attname = 'id' AND NOT attisdropped;
    SELECT pg_catalog.format_type(atttypid, atttypmod) INTO child_type
    FROM pg_catalog.pg_attribute WHERE attrelid = link.child::regclass AND attname = link.child_column AND NOT attisdropped;
    IF child_type <> parent_type THEN
      EXECUTE format(
        'ALTER TABLE %I ALTER COLUMN %I TYPE %s USING %I::%s',
        link.child, link.child_column, parent_type, link.child_column, parent_type
      );
    END IF;

    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I(id) ON DELETE CASCADE',
      link.child, link.child || '_' || link.child_column || '_102_fk', link.child_column, link.parent
    );
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS trip_personal_budgets_user_id_fk_idx ON trip_personal_budgets (user_id);

-- Notices about friend requests of deleted accounts name the person as well.
DELETE FROM user_notifications AS notice
WHERE (notice.id LIKE 'friend-request:%' OR notice.id LIKE 'friend-request-accepted:%')
  AND NOT EXISTS (
    SELECT 1 FROM friend_invites AS invite WHERE invite.token::text = split_part(notice.id, ':', 2)
  );
