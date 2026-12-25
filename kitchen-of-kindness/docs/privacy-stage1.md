# Privacy stage 1: the app's tables behind the server

Engineering note for review, 2026-12-09. Stage 1 was approved by the owner.
Stage 2 (driver sign-in) is not part of this work.

**Status: complete.** The lockdown was applied to production on 2026-12-25 and
verified: both public site keys get `401` / `42501` on all 8 tables, no public
policies, grants or Realtime tables remain, and the server role can still read
and write. The sections below describe production as it was before that.

## Production, as verified (read-only)

- The live site (kitchenofkindness.app) uses Supabase project
  `hqodnewxpgfdvjibjwgy`. Vercel project `prj_rBXYlhLoyw7SJrymO8GBtorYcbEF`;
  production serves commit `33b8f00` (main).
- Vercel **Preview and Development use the same Supabase project**, so a
  preview deploy is not isolated from real data.
- The 8 app tables (`families`, `delivery_assignments`, `family_pauses`,
  `kitchen_days`, `volunteer_weeks`, `volunteer_week_days`,
  `volunteer_week_signups`, `volunteer_week_orders`) have RLS enabled and one
  policy each: role PUBLIC, command ALL, `USING (true) WITH CHECK (true)`
  (`"Allow all operations on families"` on families, `"Allow all operations"`
  on the other 7).
- `anon` has SELECT, INSERT, UPDATE and DELETE on all 8, and EXECUTE on
  `public.kitchen_days_touch()` (a trigger function, not security definer).
- Realtime (`supabase_realtime`) publishes `kitchen_days` and
  `volunteer_week_signups`.
- The `mail_*` tables are already private (RLS on, no policies, no grants for
  anon/authenticated). Stage 1 does not touch them.

## What was exposed

The `anon` key ships in the site's JavaScript, so anyone who loads the site
has it. With it, anyone could read, change or delete every row of the 8 tables
through Supabase's REST API, without using the site at all. In the site itself:

- The public volunteer page (`/`, no login) loaded every family's address,
  unit, phone, delivery instructions and notes, and other volunteers' names
  and phones.
- The special-week page (`/week/<slug>`) read volunteers' names and phones.
- `/kitchen` had no login and showed every address.
- `/m/<n>` redirected anyone to family `n`'s address on Google Maps; family
  numbers are sequential.
- The admin, Kitchen Live and label pages hid their UI behind a password
  (a localStorage flag), but read the data with the anon key, so the data
  itself was not protected by the password.
- Realtime would send `kitchen_days` and `volunteer_week_signups` changes
  (including volunteer names and phones) to any subscriber using the anon key.

Not verified: whether anyone outside the team actually used this access. This
is an exposure, not a confirmed disclosure.

## Access levels

| Level | Who | Sees | Stage 1 |
| --- | --- | --- | --- |
| Public | anyone | per date: open/taken slots with a coarse label (group number + city/area from `addressArea`, or "Pickup"); special weeks: capacity and taken counts | yes |
| Driver | a volunteer who took a delivery | only their own deliveries' addresses and notes | interim: the coordinator sends each driver their addresses in WhatsApp. Driver sign-in is **Stage 2**; the method is still for the owner to decide |
| Organizer | kitchen team | everything | yes: server login with the admin password |

What Stage 1 implements:

- **Public** (`/api/volunteer`, `/api/volunteer/claim|cancel|delivered`,
  `/api/weeks/<slug>`, `/api/weeks/<slug>/signup|cancel`): no addresses, units,
  notes, phones, coordinates, family numbers or volunteer names/phones in any
  response. Slots have opaque ids (an HMAC of date + family number, key
  derived from `ADMIN_SESSION_SECRET`). A volunteer claims with name + phone;
  both are stored server-side and never returned. The claim returns a random
  token kept on that phone; only its sha256 is stored (`claim_token_hash`,
  never sent to any browser), and cancel / mark delivered need the token.
  Claims from before tokens existed can only be changed by organizers.
- **Organizer**: `/admin`, `/kitchen`, `/admin/print-labels`, `/admin/live`
  read and write only through `/api/data` (`lib/data/client.js` ->
  `app/api/data/route.js`): admin session cookie (`kok_admin`, httpOnly,
  30 days, path `/api`), same-origin check on writes, and only the tables and
  columns in `lib/data/schema.js`. `/kitchen` now needs the admin password
  once per device. `/m/<n>` forwards to `/api/map/<n>`, which redirects to the
  map only for a logged-in organizer. Kitchen Live polls every 10 seconds
  instead of using Realtime.
- **Database**: the server uses `SUPABASE_SERVICE_ROLE_KEY` (bypasses RLS).
  After the lockdown, anon and authenticated have no access to the 8 tables.

## Deployment order

Keep steps 2 to 5 close together: until step 4 the anon key still opens
every table, whatever the new app does.

1. **Apply** `supabase-migrations/2026-12-09-privacy-stage1-columns.sql`. Safe
   with the old app (adds a nullable column it never writes).
2. **Deploy the new app** to production. Production needs
   `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET`,
   and must not have `DATA_FAKE`.
3. **Smoke checks** in production (the old policies are still open, so nothing
   is locked out yet):
   - Public pages and API responses contain no private fields: the JSON from
     `/api/volunteer?from=…&to=…` and `/api/weeks/<slug>` has no address,
     unit, contact/phone, notes, instructions, coordinates, family numbers or
     volunteer names. In the browser's network tab, no page requests
     `*.supabase.co/rest/v1/` for any of the 8 tables (only `/api/…`).
   - Organizer pages work after login: admin (families, sign-ups, pauses,
     special weeks), `/kitchen` (asks for the password once), `/m/<n>`
     (logged in: opens the map; logged out: goes to the login).
   - Claim / cancel: claim a slot with a test name and a 555-01xx number; the
     public page shows it taken without the name; cancel it from the same
     phone; another browser can't cancel it. The same for a special-week
     sign-up. Remove the test rows in the admin afterwards.
   - Kitchen Live polls: a print or copy on another device shows up within
     about 10 seconds.
   - Labels print (`/admin/print-labels?test=1&silent=1`, then a real date).
4. **Apply** `supabase-migrations/2026-12-09-privacy-stage1-lockdown.sql`
   (check the sequence names first: the query is in its header).
5. **Verify anon is denied** for all 8 tables:
   - SQL (read-only), expect no rows from each:
     ```sql
     SELECT r, t FROM unnest(ARRAY['anon', 'authenticated', 'public']) AS r,
       unnest(ARRAY['families', 'delivery_assignments', 'family_pauses', 'kitchen_days', 'volunteer_weeks',
         'volunteer_week_days', 'volunteer_week_signups', 'volunteer_week_orders']) AS t
     WHERE has_table_privilege(r, 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE');
     SELECT tablename, policyname FROM pg_policies
     WHERE schemaname = 'public' AND tablename NOT LIKE 'mail\_%';
     SELECT tablename FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND tablename IN ('kitchen_days', 'volunteer_week_signups');
     ```
     (The `pg_policies` query also lists policies on any other non-mail table;
     check those by hand.)
   - REST with the site's anon key, once per table, expect HTTP 401 (or 403)
     with "permission denied" (code `42501`), not `200 []`:
     `curl -s "https://<project>.supabase.co/rest/v1/<table>?select=*&limit=1" -H "apikey: <anon key>" -H "Authorization: Bearer <anon key>"`
   - Realtime: a client subscribed with the anon key to `postgres_changes` on
     `kitchen_days` or `volunteer_week_signups` gets no event when the app
     changes them.
   - Repeat the step 3 checks briefly: the site still works.
6. **Privacy page**: `app/privacy/page.js` in this branch already describes
   the result of step 5 ("Who can see it"). If the lockdown is not applied the
   same day as the deploy, hold that file back and ship it after step 5.

Locally: `npm test`, and the lockdown is proven on a PGlite copy of the
production permissions by `scripts/check-privacy-lockdown.mjs` (instructions
in the file; PGlite is not an app dependency).

## Rollback

- **App**: roll back only to an earlier deploy of the **new** app. The old app
  (`33b8f00`) reads with the anon key: after the lockdown it shows nothing;
  before it, it shows everything again.
- **Database**: never re-add public policies or anon/authenticated grants;
  that re-opens every address and phone to anyone with the site key. Fix
  forward. The columns migration can stay (harmless).
- If the old app is ever needed, use a coordinator-only workflow instead:
  keep the public page off and run deliveries from the admin and WhatsApp
  until the new app is fixed.

## Known gaps

- **No rate limiting** on the public claim routes: someone could claim every
  open slot with junk names. The coordinator sees and clears them in the
  admin. A Vercel firewall rate-limit rule on `/api/volunteer/*` and
  `/api/weeks/*` would help.
- **Claim tokens live in the volunteer's browser**: on another phone, or after
  clearing the browser, they can't cancel online and message the coordinator.
- **Special-week capacity race**: capacity is checked by counting, then
  inserting, so two people taking the last spot at the same instant can both
  get in (one over capacity).
- **WhatsApp lists** the coordinator shares contain whatever they paste; until
  Stage 2, a list posted to the whole group shows every address in it.
- **Homepage season range** (Jan 25 - Jun 30, 2026) has expired: separate fix.
- **Domain renewal**: separate.
- **Vercel previews share the production database.** Give Preview (and
  Development) `DATA_FAKE=1`, or a separate Supabase project, and never the
  production service-role key.
- **New tables**: Supabase's default privileges grant every new `public` table
  to anon and authenticated. A new table needs RLS on, no policies and
  `REVOKE ALL … FROM anon, authenticated` (as here and in the mail
  migrations).
- Not reviewed in Stage 1: anything beyond the 8 tables and `mail_*` (for
  example Storage buckets or other functions).
