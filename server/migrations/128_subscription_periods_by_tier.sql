-- Paid periods are kept apart by tier: a person or a trip may hold one active PAID and one active
-- ESCORT row. Until now one active row was allowed in all, so every existing row fits the new rule.
CREATE UNIQUE INDEX IF NOT EXISTS billing_subscriptions_active_user_tier_128_idx
  ON billing_subscriptions (user_id, tier)
  WHERE subject_kind = 'user' AND status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS billing_subscriptions_active_trip_tier_128_idx
  ON billing_subscriptions (trip_id, tier)
  WHERE subject_kind = 'trip' AND status = 'active';

DROP INDEX IF EXISTS billing_subscriptions_active_user_048_idx;
DROP INDEX IF EXISTS billing_subscriptions_active_trip_048_idx;
