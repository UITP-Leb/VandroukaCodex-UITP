-- Databases that were restored from an old copy keep UUID user IDs. The addressee of a friend invite gets
-- the type of users.id there. migrate.ts applies this file to them before 051, which adds the column as
-- TEXT. Everywhere else the column exists and nothing changes.
DO $$
DECLARE
  user_id_type TEXT;
BEGIN
  SELECT format_type(atttypid, atttypmod)
    INTO user_id_type
  FROM pg_attribute
  WHERE attrelid = 'users'::regclass
    AND attname = 'id'
    AND NOT attisdropped;

  EXECUTE format(
    'ALTER TABLE friend_invites
       ADD COLUMN IF NOT EXISTS invitee_id %s REFERENCES users(id) ON DELETE SET NULL',
    user_id_type
  );
END $$;
