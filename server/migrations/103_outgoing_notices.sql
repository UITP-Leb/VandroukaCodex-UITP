-- Letters that people send to others through the site. Only what the limits need is
-- kept, for one day: who sent, a hash of the address, when. Ids are text, because
-- installations keep users.id as TEXT or UUID.
CREATE TABLE IF NOT EXISTS outgoing_notices (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  recipient_hash TEXT NOT NULL,
  delivery_failed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outgoing_notices_sender_idx ON outgoing_notices (sender_id, created_at);
CREATE INDEX IF NOT EXISTS outgoing_notices_recipient_idx ON outgoing_notices (recipient_hash, created_at);
CREATE INDEX IF NOT EXISTS outgoing_notices_created_idx ON outgoing_notices (created_at);
