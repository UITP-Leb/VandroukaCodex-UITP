-- A new account address waits here until the link sent to it is opened.
ALTER TABLE email_verification_challenges
  ADD COLUMN IF NOT EXISTS pending_email TEXT;
