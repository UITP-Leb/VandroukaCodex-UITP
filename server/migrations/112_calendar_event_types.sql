-- The calendar offers walks, meals, route points and other events, while the first
-- schema allowed only flights, hotels and activities. Keep this list equal to
-- CALENDAR_EVENT_TYPES in server/src/trips/calendarEventTypes.ts.
DO $$
DECLARE
  old_check RECORD;
BEGIN
  FOR old_check IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attname = 'type'
    WHERE con.conrelid = 'calendar_events'::regclass
      AND con.contype = 'c'
      AND con.conkey = ARRAY[att.attnum]
  LOOP
    EXECUTE format('ALTER TABLE calendar_events DROP CONSTRAINT %I', old_check.conname);
  END LOOP;

  -- A database created without the constraint may hold older kinds: they stay readable.
  IF NOT EXISTS (
    SELECT 1 FROM calendar_events
    WHERE type NOT IN ('flight', 'hotel', 'activity', 'walk', 'route-stop', 'restaurant', 'fuel', 'transport')
  ) THEN
    ALTER TABLE calendar_events
      ADD CONSTRAINT calendar_events_type_check
      CHECK (type IN ('flight', 'hotel', 'activity', 'walk', 'route-stop', 'restaurant', 'fuel', 'transport'));
  END IF;
END $$;
