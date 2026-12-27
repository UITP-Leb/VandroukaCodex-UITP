-- A reminder that a person deleted is remembered until its event, so that it is not written
-- and sent again. Rows of other kinds are removed as before.
ALTER TABLE user_notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
