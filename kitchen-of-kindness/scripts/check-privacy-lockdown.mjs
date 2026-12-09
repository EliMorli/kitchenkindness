// Checks the privacy stage 1 migrations on a local copy of the production
// permission setup, in PGlite (Postgres compiled to WebAssembly, in memory).
// Nothing real is read or written: the rows are made up (lib/data/fakeSeed.js
// and the samples below).
//
// It builds the 8 app tables, Supabase's roles and default grants, the
// "Allow all operations" policies, the kitchen_days trigger and the Realtime
// publication as they are in production today, shows that the public key's
// role (anon) can read and change everything, applies the two
// supabase-migrations/2026-12-09-privacy-stage1-*.sql files from disk, then
// shows that anon and authenticated can no longer touch the tables or their
// sequences while the server's service_role still can.
//
// PGlite is not an app dependency. Install it somewhere else and point
// NODE_PATH at it:
//   npm install --prefix /tmp/pglite @electric-sql/pglite@0.3.7
//   NODE_PATH=/tmp/pglite/node_modules node scripts/check-privacy-lockdown.mjs
// Exits with 1 if any check fails.

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { TABLES } from '../lib/data/schema.js';
import { fakeSeed } from '../lib/data/fakeSeed.js';

const MIGRATIONS = new URL('../supabase-migrations/', import.meta.url);
const COLUMNS_SQL = '2026-12-09-privacy-stage1-columns.sql';
const LOCKDOWN_SQL = '2026-12-09-privacy-stage1-lockdown.sql';

async function loadPGlite() {
  try {
    return (await import('@electric-sql/pglite')).PGlite;
  } catch {
    // import() ignores NODE_PATH; require() honors it.
    try {
      return createRequire(import.meta.url)('@electric-sql/pglite').PGlite;
    } catch {
      console.error('PGlite not found. See the comment at the top of this script.');
      process.exit(1);
    }
  }
}

// --- Production today (read-only facts checked by the lead, 2026-12-09) ---

const POLICIES = {
  families: 'Allow all operations on families',
  delivery_assignments: 'Allow all operations',
  family_pauses: 'Allow all operations',
  kitchen_days: 'Allow all operations',
  volunteer_weeks: 'Allow all operations',
  volunteer_week_days: 'Allow all operations',
  volunteer_week_signups: 'Allow all operations',
  volunteer_week_orders: 'Allow all operations'
};
const APP_TABLES = Object.keys(POLICIES);
const SEQUENCES = APP_TABLES.filter(t => t !== 'kitchen_days').map(t => `${t}_id_seq`);
const REALTIME_TABLES = ['kitchen_days', 'volunteer_week_signups'];

const PRODUCTION = `
-- Supabase's API roles: anon is the key in the website's JavaScript,
-- service_role the server's key (bypasses RLS).
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
-- Supabase's defaults: everything new in public is granted to all three.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;

CREATE TABLE public.families (
  id bigserial PRIMARY KEY, family_id integer UNIQUE, address text, instructions text, contact text,
  delivery_days text[], active boolean, notes text, created_at timestamptz DEFAULT now(), people_count integer,
  saturday_meals boolean, latitude float8, longitude float8, unit text);
CREATE TABLE public.delivery_assignments (
  id bigserial PRIMARY KEY, slot_key text UNIQUE, delivery_date date, family_id integer, volunteer_name text,
  created_at timestamptz DEFAULT now(), volunteer_phone text, delivered_at timestamptz, cancelled_at timestamp);
CREATE TABLE public.family_pauses (
  id bigserial PRIMARY KEY, family_id integer, kind text, day_name text, start_date date, end_date date,
  reason text, created_at timestamptz DEFAULT now());
CREATE TABLE public.kitchen_days (
  delivery_date date PRIMARY KEY, printed_at timestamptz, printed_labels integer, copied_at timestamptz,
  delivered_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.volunteer_weeks (
  id bigserial PRIMARY KEY, slug text UNIQUE, title text, subtitle text, emoji text, start_date date,
  end_date date, active boolean, created_at timestamptz DEFAULT now());
CREATE TABLE public.volunteer_week_days (
  id bigserial PRIMARY KEY, week_id bigint REFERENCES public.volunteer_weeks(id) ON DELETE CASCADE, date date,
  capacity integer, note text, time_label text, UNIQUE (date, week_id));
CREATE TABLE public.volunteer_week_signups (
  id bigserial PRIMARY KEY, day_id bigint REFERENCES public.volunteer_week_days(id) ON DELETE CASCADE,
  volunteer_name text, volunteer_phone text, created_at timestamptz DEFAULT now(), cancelled_at timestamptz);
CREATE TABLE public.volunteer_week_orders (
  id bigserial PRIMARY KEY, week_id bigint REFERENCES public.volunteer_weeks(id) ON DELETE CASCADE,
  family_id integer, label text, address text, unit text, contact text, instructions text, notes text,
  people_count integer, delivery_date date, sort_order integer, created_at timestamptz DEFAULT now());

${APP_TABLES.map(t => `ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;
CREATE POLICY "${POLICIES[t]}" ON public.${t} FOR ALL USING (true) WITH CHECK (true);`).join('\n')}

CREATE FUNCTION public.kitchen_days_touch() RETURNS trigger LANGUAGE plpgsql SET search_path = ''
  AS 'BEGIN NEW.updated_at := now(); RETURN NEW; END';
CREATE TRIGGER kitchen_days_touch BEFORE UPDATE ON public.kitchen_days
  FOR EACH ROW EXECUTE FUNCTION public.kitchen_days_touch();

CREATE PUBLICATION supabase_realtime FOR TABLE ${REALTIME_TABLES.map(t => `public.${t}`).join(', ')};

-- An already-private mail table: the lockdown must leave it as it is.
CREATE TABLE public.mail_settings (id smallint PRIMARY KEY DEFAULT 1, mode text NOT NULL DEFAULT 'off');
ALTER TABLE public.mail_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mail_settings FROM anon, authenticated;
INSERT INTO public.mail_settings (id) VALUES (1);
`;

// One made-up row per table (written, changed and deleted by each role), the
// change made to it, and its key column. week 1 and day 1 come from fakeSeed.
const SAMPLES = {
  families: {
    row: { family_id: 990, address: '990 Example Ave, Testville, CA 90000', contact: '(555) 010-0190',
      delivery_days: ['Sunday'], active: true, people_count: 2, notes: '', instructions: 'Leave at door' },
    change: { notes: 'Test note' }
  },
  delivery_assignments: {
    row: { slot_key: '2026-12-13_990', delivery_date: '2026-12-13', family_id: 990, volunteer_name: 'Test Driver',
      volunteer_phone: '(555) 010-0191' },
    change: { delivered_at: '2026-12-13T20:00:00Z' }
  },
  family_pauses: {
    row: { family_id: 990, kind: 'day', day_name: 'Sunday', start_date: '2026-12-13', end_date: '2026-12-20', reason: '' },
    change: { reason: 'Test reason' }
  },
  kitchen_days: {
    row: { delivery_date: '2026-12-13', printed_labels: 3, updated_at: '2000-01-01T00:00:00Z' },
    change: { printed_labels: 4 },
    key: 'delivery_date'
  },
  volunteer_weeks: {
    row: { slug: 'check-week', title: 'Check Week', subtitle: '', emoji: '🧪', start_date: '2026-12-20',
      end_date: '2026-12-24', active: true },
    change: { active: false }
  },
  volunteer_week_days: {
    row: { week_id: 1, date: '2027-01-03', capacity: 2, note: '', time_label: '' },
    change: { capacity: 3 }
  },
  volunteer_week_signups: {
    row: { day_id: 1, volunteer_name: 'Test Helper', volunteer_phone: '(555) 010-0192' },
    change: { cancelled_at: '2026-12-13T20:00:00Z' }
  },
  volunteer_week_orders: {
    row: { week_id: 1, label: 'Test order', address: '2 Sample St, Sampleton, CA 90001', contact: '(555) 010-0193',
      people_count: 1, sort_order: 9 },
    change: { notes: 'Test note' }
  }
};

// --- Small helpers ---

const results = { ok: 0, fail: 0 };
function check(pass, label, detail = '') {
  results[pass ? 'ok' : 'fail'] += 1;
  console.log(`${pass ? 'ok  ' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
}

const insertSql = (table, row) => {
  const cols = Object.keys(row);
  return [
    `INSERT INTO public.${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    cols.map(c => row[c])
  ];
};

// Runs fn as `role`; returns { value } or { error: { code, message } }.
async function asRole(db, role, fn) {
  await db.exec(`SET ROLE ${role}`);
  try {
    return { value: await fn() };
  } catch (err) {
    return { error: { code: err.code, message: err.message } };
  } finally {
    await db.exec('RESET ROLE');
  }
}

// Each of select / insert / update / delete as `role`, on one table.
async function crud(db, role, table) {
  const { row, change, key = 'id' } = SAMPLES[table];
  const [ins, params] = insertSql(table, row);
  const out = {};
  out.select = await asRole(db, role, async () => (await db.query(`SELECT * FROM public.${table}`)).rows.length);
  out.insert = await asRole(db, role, async () => (await db.query(`${ins} RETURNING ${key}`, params)).rows[0][key]);
  // Later steps need a row to act on: if the role couldn't insert, use the
  // owner's (it's removed again below).
  const id = out.insert.value ?? (await db.query(`${ins} RETURNING ${key}`, params)).rows[0][key];
  const sets = Object.keys(change).map((c, i) => `${c} = $${i + 2}`).join(', ');
  out.update = await asRole(db, role, async () =>
    (await db.query(`UPDATE public.${table} SET ${sets} WHERE ${key} = $1 RETURNING *`, [id, ...Object.values(change)])).rows[0]);
  out.delete = await asRole(db, role, async () =>
    (await db.query(`DELETE FROM public.${table} WHERE ${key} = $1`, [id])).affectedRows);
  await db.query(`DELETE FROM public.${table} WHERE ${key} = $1`, [id]);
  return out;
}

const STEPS = ['select', 'insert', 'update', 'delete'];
const worked = out => STEPS.every(s => !out[s].error);
const denied = out => STEPS.every(s => out[s].error?.code === '42501'); // insufficient_privilege

async function privileges(db, role) {
  const tables = await db.query(
    `SELECT t FROM unnest($1::text[]) AS t
     WHERE has_table_privilege($2, 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')`,
    [APP_TABLES, role]);
  const sequences = await db.query(
    `SELECT s FROM unnest($1::text[]) AS s WHERE has_sequence_privilege($2, 'public.' || s, 'USAGE, SELECT, UPDATE')`,
    [SEQUENCES, role]);
  return { tables: tables.rows.map(r => r.t), sequences: sequences.rows.map(r => r.s) };
}

const touchAllowed = async (db, role) =>
  (await db.query(`SELECT has_function_privilege($1, 'public.kitchen_days_touch()', 'EXECUTE') AS ok`, [role])).rows[0].ok;

const realtimeTables = async db =>
  (await db.query(`SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' ORDER BY 1`)).rows
    .map(r => r.tablename);

const mailAcl = async db => (await db.query(`SELECT relacl::text AS acl FROM pg_class WHERE oid = 'public.mail_settings'::regclass`)).rows[0].acl;

// --- The check ---

const PGlite = await loadPGlite();
const db = new PGlite();
await db.waitReady;
console.log((await db.query('SELECT version() AS v')).rows[0].v.split(' on ')[0], '(PGlite, in memory)\n');

check(
  APP_TABLES.length === 8 && APP_TABLES.every(t => TABLES[t]) && Object.keys(TABLES).length === 8,
  'the 8 tables here are the 8 in lib/data/schema.js'
);

await db.exec(PRODUCTION);
// Made-up rows: fakeSeed's families, special week and its days and order.
const seed = fakeSeed(new Date(2026, 11, 13));
for (const table of APP_TABLES) {
  for (const row of seed[table]) await db.query(...insertSql(table, row));
  if (table !== 'kitchen_days' && seed[table].length) {
    await db.query(`SELECT setval('public.${table}_id_seq', (SELECT max(id) FROM public.${table}))`);
  }
}
const mailAclBefore = await mailAcl(db);

console.log('\nProduction today:');
const anonSees = await asRole(db, 'anon', async () =>
  (await db.query(`SELECT family_id, address, contact FROM public.families WHERE address IS NOT NULL`)).rows.length);
check(anonSees.value === seed.families.length, 'anon reads every family address and phone', `${anonSees.value} rows`);
for (const table of APP_TABLES) {
  const out = await crud(db, 'anon', table);
  check(worked(out), `anon can select, insert, update and delete ${table}`);
}
const anonBefore = await privileges(db, 'anon');
check(anonBefore.sequences.length === SEQUENCES.length, 'anon has every id sequence', `${anonBefore.sequences.length} of 7`);
check(await touchAllowed(db, 'anon'), 'anon may execute kitchen_days_touch()');
check(JSON.stringify(await realtimeTables(db)) === JSON.stringify(REALTIME_TABLES), 'Realtime publishes kitchen_days, volunteer_week_signups');

console.log(`\nApplying ${COLUMNS_SQL} and ${LOCKDOWN_SQL} from disk:`);
const columnsSql = await readFile(new URL(COLUMNS_SQL, MIGRATIONS), 'utf8');
const lockdownSql = await readFile(new URL(LOCKDOWN_SQL, MIGRATIONS), 'utf8');
await db.exec(columnsSql);
check(true, 'columns migration applied');
await db.exec(lockdownSql);
check(true, 'lockdown migration applied');

console.log('\nAfter the migrations:');
// 'public' is PUBLIC, the pseudo-role every role inherits from.
for (const role of ['anon', 'authenticated', 'public']) {
  const left = await privileges(db, role);
  check(!left.tables.length && !left.sequences.length, `${role} has no privilege on the 8 tables or 7 sequences`,
    [...left.tables, ...left.sequences].join(', '));
}
for (const role of ['anon', 'authenticated']) {
  const failed = [];
  for (const table of APP_TABLES) {
    const out = await crud(db, role, table);
    if (!denied(out)) failed.push(`${table}: ${STEPS.filter(s => !out[s].error).join('/') || 'other error'}`);
  }
  check(!failed.length, `${role}: select, insert, update and delete are denied on all 8 tables`, failed.join('; '));
}
for (const role of ['anon', 'authenticated', 'public']) {
  check(!(await touchAllowed(db, role)), `${role} may not execute kitchen_days_touch()`);
}

const policies = await db.query(`SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1)`, [APP_TABLES]);
check(policies.rows.length === 0, 'no policies left on the 8 tables', policies.rows.map(r => `${r.tablename}: ${r.policyname}`).join('; '));
const rls = await db.query(`SELECT relname FROM pg_class WHERE oid = ANY($1::regclass[]) AND relrowsecurity`, [APP_TABLES.map(t => `public.${t}`)]);
check(rls.rows.length === 8, 'RLS still enabled on all 8 tables', `${rls.rows.length} of 8`);

const serviceFailed = [];
for (const table of APP_TABLES) {
  const out = await crud(db, 'service_role', table);
  if (!worked(out)) serviceFailed.push(`${table}: ${STEPS.filter(s => out[s].error).map(s => `${s} ${out[s].error.message}`).join('; ')}`);
  if (table === 'kitchen_days') {
    check(out.update.value && new Date(out.update.value.updated_at) > new Date('2000-01-02'),
      'service_role update of kitchen_days still fires the updated_at trigger');
  }
}
// Firing a trigger needs no EXECUTE, so the revoke can't break the server
// even if service_role only had EXECUTE through PUBLIC.
await db.exec(`BEGIN; REVOKE EXECUTE ON FUNCTION public.kitchen_days_touch() FROM service_role;
  INSERT INTO public.kitchen_days (delivery_date, updated_at) VALUES ('2026-12-14', '2000-01-01'); SET LOCAL ROLE service_role;`);
const fired = await db.query(`UPDATE public.kitchen_days SET printed_labels = 1 WHERE delivery_date = '2026-12-14' RETURNING updated_at`)
  .then(r => new Date(r.rows[0].updated_at) > new Date('2000-01-02'), () => false);
await db.exec('ROLLBACK');
check(fired, 'the trigger fires for service_role even without EXECUTE on it');
check(!serviceFailed.length, 'service_role can still select, insert, update and delete all 8 tables', serviceFailed.join('; '));
const serviceRows = await asRole(db, 'service_role', async () => (await db.query('SELECT count(*)::int AS n FROM public.families')).rows[0].n);
check(serviceRows.value === seed.families.length, 'service_role reads every family', `${serviceRows.value} rows`);

const hashCols = await db.query(
  `SELECT table_name, data_type FROM information_schema.columns
   WHERE table_schema = 'public' AND column_name = 'claim_token_hash' ORDER BY 1`);
check(
  JSON.stringify(hashCols.rows) === JSON.stringify([
    { table_name: 'delivery_assignments', data_type: 'text' },
    { table_name: 'volunteer_week_signups', data_type: 'text' }
  ]),
  'claim_token_hash (text) exists on delivery_assignments and volunteer_week_signups'
);
const missing = [];
for (const [table, spec] of Object.entries(TABLES)) {
  const cols = (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table])).rows.map(r => r.column_name);
  for (const c of spec.columns) if (!cols.includes(c)) missing.push(`${table}.${c}`);
}
check(!missing.length, 'every column in lib/data/schema.js exists after the migrations', missing.join(', '));

const realtimeLeft = await realtimeTables(db);
check(!realtimeLeft.some(t => APP_TABLES.includes(t)), 'Realtime publishes none of the 8 tables', realtimeLeft.join(', '));

check((await mailAcl(db)) === mailAclBefore, 'mail_settings grants unchanged');
const mailRead = await asRole(db, 'service_role', async () => (await db.query('SELECT mode FROM public.mail_settings')).rows.length);
check(mailRead.value === 1, 'service_role still reads mail_settings');

console.log('\nRunning them again:');
await db.exec(columnsSql);
check(true, 'columns migration is safe to run again');
const rerun = await db.exec(lockdownSql).then(() => null, err => err.message);
check(/not part of the publication/.test(rerun || ''), 'lockdown again: only the publication step errors (already removed)', rerun || 'no error');
await db.exec(lockdownSql.replace(/^ALTER PUBLICATION[^;]*;/m, ''));
check(true, 'lockdown without the publication step is safe to run again');

console.log(`\n${results.ok} passed, ${results.fail} failed`);
await db.close();
process.exit(results.fail ? 1 : 0);
