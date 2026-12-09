// The public "special week" sign-up page's API (app/api/weeks/*), as plain
// functions so tests can call them. Each takes a context { db, now } (db from
// serverDb()) and returns data the routes send back.
//
// The page sees each day's capacity and how many spots are taken, never who
// took them: volunteer names and phones are stored for the coordinator only.
// Signing up returns a random token; only its sha256 is stored
// (claim_token_hash), and cancelling needs the token, so only the person who
// signed up can cancel. Sign-ups made before tokens existed have no hash:
// only organizers can change those (admin page).
//
// Capacity is checked before inserting, and again after: when several
// sign-ups race for the last spot (or a script sends many at once), the
// earliest keep the spots and a later one over capacity backs itself out.

import { createHash, randomBytes } from 'node:crypto';

const ok = body => ({ status: 200, body });
const fail = (status, error, message) => ({ status, body: { error, message } });
const noWeek = () => fail(404, 'not_found', "This sign-up week doesn't exist.");
const notYours = () =>
  fail(403, 'not_yours', "This sign-up can't be changed from this phone. Please message the coordinator in WhatsApp.");

const TOKEN = /^[A-Za-z0-9_-]{32}$/; // 24 random bytes, base64url
export const hashToken = token => createHash('sha256').update(token).digest('hex');

const dbError = e => Object.assign(new Error(e?.message || 'Database error'), { code: e?.code || '' });

// One line of plain text: no control characters, single spaces, trimmed.
const cleanText = v =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';

const isSlug = s => typeof s === 'string' && s.length > 0 && s.length <= 120;

// A row id from a number or a string of digits, else null.
function toId(v) {
  const n = typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// Today in Los Angeles (the kitchen's day), whatever the server's time zone.
export function weekToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const part = type => parts.find(p => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// --- Database (serverDb from lib/data/serverClient.js) ---

const WEEK_COLUMNS = 'id,slug,title,subtitle,emoji,start_date,end_date,active';
const PAGE = 1000;

async function loadWeekRow(db, slug) {
  const { data, error } = await db.from('volunteer_weeks').select(WEEK_COLUMNS).eq('slug', slug).maybeSingle();
  if (error) throw dbError(error);
  return data;
}

// Active (not cancelled) sign-ups per day id, as String(day id) -> count.
// A page at a time in id order (one response is capped at 1000 rows).
async function activeCounts(db, dayIds) {
  const counts = new Map(dayIds.map(id => [String(id), 0]));
  if (!dayIds.length) return counts;
  for (let last = 0; ;) {
    const { data, error } = await db
      .from('volunteer_week_signups')
      .select('id,day_id')
      .in('day_id', dayIds)
      .is('cancelled_at', null)
      .gt('id', last)
      .order('id')
      .limit(PAGE);
    if (error) throw dbError(error);
    for (const r of data || []) counts.set(String(r.day_id), (counts.get(String(r.day_id)) || 0) + 1);
    if (!data || data.length < PAGE) return counts;
    last = data[data.length - 1].id;
  }
}

// --- API ---

// GET: the week and its days with how many spots are taken, or null when
// there is no such week. `today` is the kitchen's date, so the page and the
// server agree on which days have passed. Keep it this small.
export async function publicWeek({ db, now = new Date() }, slug) {
  if (!isSlug(slug)) return null;
  const week = await loadWeekRow(db, slug);
  if (!week) return null;
  const { data: days, error } = await db
    .from('volunteer_week_days')
    .select('id,date,capacity,time_label,note')
    .eq('week_id', week.id)
    .order('date');
  if (error) throw dbError(error);
  const counts = await activeCounts(db, (days || []).map(d => d.id));
  return {
    week: {
      slug: week.slug, title: week.title, subtitle: week.subtitle, emoji: week.emoji,
      start_date: week.start_date, end_date: week.end_date, active: !!week.active
    },
    days: (days || []).map(d => ({
      id: d.id,
      date: d.date,
      capacity: d.capacity ?? null,
      time_label: d.time_label || '',
      note: d.note || '',
      taken: counts.get(String(d.id)) || 0
    })),
    today: weekToday(now)
  };
}

// POST signup { slug, dayId, name, phone } -> { ok, token, signupId }
export async function signup({ db, now = new Date() }, input = {}) {
  const dayId = toId(input.dayId);
  const name = cleanText(input.name);
  const phone = cleanText(input.phone);
  if (!isSlug(input.slug)) return noWeek();
  if (dayId == null) return fail(400, 'bad_day', 'Pick a day.');
  if (!name || name.length > 80) return fail(400, 'bad_name', 'Please enter your name (up to 80 characters).');
  if (phone.length < 7 || phone.length > 30) return fail(400, 'bad_phone', 'Please enter a phone number we can reach you at.');

  const week = await loadWeekRow(db, input.slug);
  if (!week) return noWeek();
  if (!week.active) return fail(409, 'closed', 'This sign-up week is closed.');
  const { data: day, error } = await db
    .from('volunteer_week_days')
    .select('id,date,capacity')
    .eq('id', dayId)
    .eq('week_id', week.id)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!day) return fail(404, 'no_day', "This day isn't on the sign-up sheet anymore. Please reload the page.");
  if (day.date < weekToday(now)) return fail(400, 'past', 'That day has passed. Please pick another day.');

  if (day.capacity != null) {
    const { count, error: e } = await db
      .from('volunteer_week_signups')
      .select('id', { count: 'exact', head: true })
      .eq('day_id', day.id)
      .is('cancelled_at', null);
    if (e) throw dbError(e);
    if ((count ?? 0) >= day.capacity) return fail(409, 'full', 'This day just filled up. Please pick another day.');
  }

  const token = randomBytes(24).toString('base64url');
  const { data: row, error: e } = await db
    .from('volunteer_week_signups')
    .insert({ day_id: day.id, volunteer_name: name, volunteer_phone: phone, claim_token_hash: hashToken(token) })
    .select('id')
    .single();
  if (e) throw dbError(e);
  if (day.capacity != null) {
    const { data: firsts, error: e2 } = await db
      .from('volunteer_week_signups')
      .select('id')
      .eq('day_id', day.id)
      .is('cancelled_at', null)
      .order('id', { ascending: true })
      .limit(day.capacity);
    if (e2) throw dbError(e2);
    if (!(firsts || []).some(s => s.id === row.id)) {
      const { error: e3 } = await db.from('volunteer_week_signups').update({ cancelled_at: now.toISOString() }).eq('id', row.id);
      if (e3) throw dbError(e3);
      return fail(409, 'full', 'This day just filled up. Please pick another day.');
    }
  }
  return ok({ ok: true, token, signupId: row.id });
}

// POST cancel { slug, signupId, token } -> { ok }. Only the token's own,
// active sign-up on a day of this week.
export async function cancel({ db, now = new Date() }, input = {}) {
  const signupId = toId(input.signupId);
  const { token } = input;
  if (!isSlug(input.slug) || signupId == null || typeof token !== 'string' || !TOKEN.test(token)) return notYours();
  const hash = hashToken(token);
  const { data: row, error } = await db
    .from('volunteer_week_signups')
    .select('id,day_id')
    .eq('id', signupId)
    .eq('claim_token_hash', hash)
    .is('cancelled_at', null)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!row) return notYours();
  const week = await loadWeekRow(db, input.slug);
  if (!week) return notYours();
  const { data: day, error: dErr } = await db
    .from('volunteer_week_days')
    .select('id')
    .eq('id', row.day_id)
    .eq('week_id', week.id)
    .maybeSingle();
  if (dErr) throw dbError(dErr);
  if (!day) return notYours();

  // Only while it is still theirs and active.
  const { data, error: e } = await db
    .from('volunteer_week_signups')
    .update({ cancelled_at: now.toISOString() })
    .eq('id', row.id)
    .eq('claim_token_hash', hash)
    .is('cancelled_at', null)
    .select('id');
  if (e) throw dbError(e);
  return data?.length ? ok({ ok: true }) : notYours();
}
