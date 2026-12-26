-- Prices of the catalog and of the trip wizard are in BYN, so a trip created
-- without the wizard starts in BYN as well. Existing trips keep their currency.
ALTER TABLE trips ALTER COLUMN currency SET DEFAULT 'BYN';

-- What every amount of a trip budget was before the trip switched to another
-- currency. The next switch converts from here, so rounding does not add up and
-- switching back returns the amounts people entered.
DO $$
DECLARE
  trip_id_type TEXT;
BEGIN
  SELECT pg_catalog.format_type(a.atttypid, a.atttypmod)
    INTO trip_id_type
  FROM pg_catalog.pg_attribute a
  WHERE a.attrelid = 'trips'::regclass AND a.attname = 'id' AND NOT a.attisdropped;

  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS budget_currency_origins (
       trip_id %s NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
       item TEXT NOT NULL,
       amount NUMERIC NOT NULL,
       currency TEXT NOT NULL,
       converted_amount NUMERIC NOT NULL,
       converted_currency TEXT NOT NULL,
       PRIMARY KEY (trip_id, item)
     )',
    trip_id_type
  );
END $$;
