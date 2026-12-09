-- Privacy stage 1, part 1 of 2: a column for volunteer claim tokens.
--
-- When a volunteer claims a delivery slot (/api/volunteer/claim) or a
-- special-week day (/api/weeks/<slug>/signup), the server gives their phone a
-- random token and stores only its sha256 here. Cancelling, or marking the
-- delivery done, needs that token, so only the person who claimed a slot can
-- change it from the public page. Rows from before this column have no hash;
-- only organizers can change those. The column is server-only: it is never
-- sent to a browser, not even an organizer's (lib/data/schema.js
-- SERVER_ONLY_COLUMNS).
--
-- Safe to apply BEFORE the new app is deployed: nullable, no default, and the
-- old app never writes it (its select('*') just gets an extra empty column).
-- The new app needs it, so apply this first. Re-running it changes nothing.
-- Until the lockdown is applied the public key can still read the hashes;
-- a hash can't be turned back into its token, so that is harmless.
-- See docs/privacy-stage1.md for the rollout order; the lockdown
-- (2026-12-09-privacy-stage1-lockdown.sql) comes later.

ALTER TABLE public.delivery_assignments
  ADD COLUMN IF NOT EXISTS claim_token_hash text;

ALTER TABLE public.volunteer_week_signups
  ADD COLUMN IF NOT EXISTS claim_token_hash text;
