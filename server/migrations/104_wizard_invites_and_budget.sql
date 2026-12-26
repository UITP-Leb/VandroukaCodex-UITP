-- An invitation whose message was not delivered. The next attempt repeats only these ones;
-- the others keep their link.
ALTER TABLE trip_group_invites ADD COLUMN IF NOT EXISTS delivery_failed_at TIMESTAMPTZ;

-- The creation wizard used to store its suggested amount also for "no limit", where nobody
-- entered it. A total that was changed afterwards differs from the suggestion and stays.
UPDATE trips
SET total_budget = 0
WHERE creation_state_json ->> 'budgetMode' = 'no-limit'
  AND total_budget > 0
  AND total_budget = CASE
    WHEN jsonb_typeof(creation_state_json -> 'budgetAmount') = 'number'
    THEN round((creation_state_json ->> 'budgetAmount')::numeric, 2)
  END;
