-- Deleting a trip or an account must not leave notifications and personal
-- limits behind. These tables store identifiers as text while trips and users
-- may use UUID, so a trigger does what a foreign key cannot.

CREATE INDEX IF NOT EXISTS user_notifications_trip_111_idx
  ON user_notifications (trip_id) WHERE trip_id IS NOT NULL;

DELETE FROM user_notifications n
WHERE n.trip_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.id::text = n.trip_id::text);

DELETE FROM trip_personal_budgets b
WHERE NOT EXISTS (SELECT 1 FROM trips t WHERE t.id::text = b.trip_id::text)
   OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = b.user_id::text);

CREATE OR REPLACE FUNCTION delete_trip_leftovers_111()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM user_notifications WHERE trip_id::text = OLD.id::text;
  DELETE FROM trip_personal_budgets WHERE trip_id::text = OLD.id::text;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trips_leftovers_111_trigger ON trips;
CREATE TRIGGER trips_leftovers_111_trigger
AFTER DELETE ON trips
FOR EACH ROW EXECUTE FUNCTION delete_trip_leftovers_111();

CREATE OR REPLACE FUNCTION delete_user_leftovers_111()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM trip_personal_budgets WHERE user_id::text = OLD.id::text;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS users_leftovers_111_trigger ON users;
CREATE TRIGGER users_leftovers_111_trigger
AFTER DELETE ON users
FOR EACH ROW EXECUTE FUNCTION delete_user_leftovers_111();

-- People who left a trip before this version may still be marked on its places.
-- Their marks are removed. A place that nobody else had chosen goes to the
-- organizer, who can keep or remove it, instead of being shared by everybody.
WITH stale AS (
  SELECT s.trip_id, s.selection_id,
         ARRAY(
           SELECT marked.id
           FROM unnest(s.assigned_membership_ids) WITH ORDINALITY AS marked(id, place)
           WHERE EXISTS (
             SELECT 1 FROM trip_members m
             WHERE m.trip_id::text = s.trip_id::text AND m.membership_id::text = marked.id
           )
           ORDER BY marked.place
         ) AS active_ids,
         ARRAY(
           SELECT m.membership_id::text
           FROM trip_members m
           JOIN trips t ON t.id::text = m.trip_id::text AND t.owner_id::text = m.user_id::text
           WHERE m.trip_id::text = s.trip_id::text AND m.membership_id IS NOT NULL
           LIMIT 1
         ) AS organizer_ids
  FROM trip_location_selections s
  WHERE EXISTS (
    SELECT 1 FROM unnest(s.assigned_membership_ids) AS marked(id)
    WHERE NOT EXISTS (
      SELECT 1 FROM trip_members m
      WHERE m.trip_id::text = s.trip_id::text AND m.membership_id::text = marked.id
    )
  )
)
UPDATE trip_location_selections s
SET assigned_membership_ids = CASE
      WHEN cardinality(stale.active_ids) > 0 THEN stale.active_ids
      ELSE stale.organizer_ids
    END,
    revision = s.revision + 1,
    updated_at = now()
FROM stale
WHERE s.trip_id = stale.trip_id AND s.selection_id = stale.selection_id;
