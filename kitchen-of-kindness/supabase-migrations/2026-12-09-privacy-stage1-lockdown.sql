-- Privacy stage 1, part 2 of 2: the public site key loses all access to the
-- app's 8 tables.
--
-- What it does: drops the "Allow all operations" policies, keeps RLS on with
-- NO policies, revokes every table and sequence privilege from the public
-- roles (anon = the key in the website's JavaScript; authenticated = any
-- Supabase Auth user, which the app doesn't use), stops anyone but the server
-- from running kitchen_days_touch(), and takes kitchen_days and
-- volunteer_week_signups out of Realtime. Afterwards only the service role
-- (the app's server routes, SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS)
-- can read or write these tables, the same as the mail_* tables. The mail_*
-- tables are not touched here.
--
-- Rollout order (details in docs/privacy-stage1.md):
--   1. 2026-12-09-privacy-stage1-columns.sql
--   2. deploy the new app (every page reads through the server)
--   3. smoke-check it in production
--   4. THIS FILE. Applying it while the old app is live breaks the old app
--      (the volunteer page, admin, kitchen and labels would show nothing).
--   5. verify anon is denied (REST and Realtime), then update /privacy
--
-- Rollback: do NOT re-add public policies or grants (that re-opens every
-- address and phone number to anyone with the site key). Fix forward in the
-- app, or roll the app back to an earlier deploy of the NEW app. If the old
-- app is ever needed again, use a coordinator-only workflow instead.
--
-- Before applying, check the sequence names in step 2 (one row per table; if
-- a name differs, use that one; a NULL means no sequence, so drop that name).
-- A wrong name makes the statement fail instead of being skipped (run as one
-- script, that rolls the whole file back):
--   SELECT t, pg_get_serial_sequence('public.' || t, 'id')
--   FROM unnest(ARRAY['families', 'delivery_assignments', 'family_pauses',
--     'volunteer_weeks', 'volunteer_week_days', 'volunteer_week_signups',
--     'volunteer_week_orders']) AS t;
--
-- Plain statements only (no DO blocks: the SQL tool times out on
-- dollar-quoted bodies). Every statement is safe to run again except the
-- last one, which errors once the tables are already out of the publication.
-- Proven on a local copy of the production permission setup by
-- scripts/check-privacy-lockdown.mjs.

-- 1. No policies: with RLS on and no policy, roles that don't bypass RLS see
--    no rows and can change none, even if a grant were added back by mistake.
DROP POLICY IF EXISTS "Allow all operations on families" ON public.families;
DROP POLICY IF EXISTS "Allow all operations" ON public.delivery_assignments;
DROP POLICY IF EXISTS "Allow all operations" ON public.family_pauses;
DROP POLICY IF EXISTS "Allow all operations" ON public.kitchen_days;
DROP POLICY IF EXISTS "Allow all operations" ON public.volunteer_weeks;
DROP POLICY IF EXISTS "Allow all operations" ON public.volunteer_week_days;
DROP POLICY IF EXISTS "Allow all operations" ON public.volunteer_week_signups;
DROP POLICY IF EXISTS "Allow all operations" ON public.volunteer_week_orders;

ALTER TABLE public.families               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_assignments   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.family_pauses          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kitchen_days           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_weeks        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_week_days    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_week_signups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_week_orders  ENABLE ROW LEVEL SECURITY;

-- 2. No grants for the public roles (PUBLIC too, which every role inherits):
--    any request with the site key now fails with "permission denied".
REVOKE ALL ON
  public.families, public.delivery_assignments, public.family_pauses, public.kitchen_days,
  public.volunteer_weeks, public.volunteer_week_days, public.volunteer_week_signups, public.volunteer_week_orders
  FROM PUBLIC, anon, authenticated;

-- kitchen_days has a date key and no sequence.
REVOKE ALL ON SEQUENCE
  public.families_id_seq, public.delivery_assignments_id_seq, public.family_pauses_id_seq,
  public.volunteer_weeks_id_seq, public.volunteer_week_days_id_seq, public.volunteer_week_signups_id_seq,
  public.volunteer_week_orders_id_seq
  FROM PUBLIC, anon, authenticated;

-- 3. The kitchen_days updated_at trigger keeps firing for the server's
--    updates (a trigger doesn't need EXECUTE); nobody else may call it.
REVOKE EXECUTE ON FUNCTION public.kitchen_days_touch() FROM PUBLIC, anon, authenticated;

-- 4. Realtime: the new app polls through the server instead.
ALTER PUBLICATION supabase_realtime DROP TABLE public.kitchen_days, public.volunteer_week_signups;
