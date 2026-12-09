// The public volunteer page's API (app/api/volunteer/*), as plain functions
// so tests can call them. Each takes a context { db, key, now } (db from
// serverDb(), key from slotSecret()) and the request's input, and returns
// { status, body }; error bodies are { error: code, message }.
//
// Claiming a slot returns a random token; only its sha256 is stored
// (claim_token_hash), and cancelling or marking delivered needs the token, so
// only the person who claimed a slot can change it. Claims made before tokens
// existed have no hash: only organizers can change those (admin page).
// Volunteer names and phones are stored, never returned.

import { createHash, randomBytes } from 'node:crypto';
import {
  addDays, daySheet, daysBetween, dbError, familiesOn, isKitchenDay, isYmd, kitchenToday, loadClaims,
  loadFamilies, slotId, slotKey
} from './slots.js';

export const MAX_RANGE_DAYS = 400;
export const MAX_AHEAD_DAYS = 120;

const ok = body => ({ status: 200, body });
const fail = (status, error, message) => ({ status, body: { error, message } });
const taken = () => fail(409, 'taken', 'Someone just signed up for this delivery. Please pick another one.');
const notYours = () =>
  fail(403, 'not_yours', "This sign-up can't be changed from this phone. Please message the coordinator in WhatsApp.");

const TOKEN = /^[A-Za-z0-9_-]{32}$/; // 24 random bytes, base64url
export const hashToken = token => createHash('sha256').update(token).digest('hex');

// One line of plain text: no control characters, single spaces, trimmed.
const cleanText = v =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';

// GET: the sheet for every Sunday-Thursday from..to (at most 400 days).
// No count of distinct volunteers: with a name of their choosing, anyone
// could use it to test whether a person is signed up.
export async function listDays({ db, key }, { from, to } = {}) {
  if (!isYmd(from) || !isYmd(to) || from > to) return fail(400, 'bad_range', 'Pick a valid date range.');
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) return fail(400, 'bad_range', 'Pick a shorter date range.');
  const [families, claims] = await Promise.all([loadFamilies(db), loadClaims(db, from, to)]);
  const days = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (isKitchenDay(date)) days.push(daySheet(key, date, families, claims));
  }
  return ok({ days });
}

// A date someone may sign up for: Sunday-Thursday, from today (Los Angeles)
// up to 120 days ahead. Returns an error result, or null when fine.
function checkClaimDate(date, now) {
  if (!isYmd(date)) return fail(400, 'bad_date', 'Pick a delivery day.');
  if (!isKitchenDay(date)) return fail(400, 'bad_date', 'Deliveries are Sunday to Thursday. Please pick one of those days.');
  const ahead = daysBetween(kitchenToday(now), date);
  if (ahead < 0) return fail(400, 'past', 'That day has passed. Please pick today or a later day.');
  if (ahead > MAX_AHEAD_DAYS) {
    return fail(400, 'too_far', `Sign-ups open ${MAX_AHEAD_DAYS} days ahead. Please pick an earlier day.`);
  }
  return null;
}

// POST claim { date, slot, name, phone } -> { ok, token }
export async function claim({ db, key, now = new Date() }, input = {}) {
  const { date, slot } = input;
  const badDate = checkClaimDate(date, now);
  if (badDate) return badDate;
  const name = cleanText(input.name);
  const phone = cleanText(input.phone);
  if (!name || name.length > 80) return fail(400, 'bad_name', 'Please enter your name (up to 80 characters).');
  if (phone.length < 7 || phone.length > 30) return fail(400, 'bad_phone', 'Please enter a phone number we can reach you at.');

  const families = await loadFamilies(db);
  const family = typeof slot === 'string' && familiesOn(families, date).find(f => slotId(key, date, f.family_id) === slot);
  if (!family) return fail(404, 'no_slot', "This delivery isn't on the list for that day anymore. Please reload the page.");

  const k = slotKey(date, family.family_id);
  const token = randomBytes(24).toString('base64url');
  const mine = { volunteer_name: name, volunteer_phone: phone, claim_token_hash: hashToken(token) };
  const { data: row, error } = await db.from('delivery_assignments').select('id,cancelled_at').eq('slot_key', k).maybeSingle();
  if (error) throw dbError(error);
  if (row && row.cancelled_at == null) return taken();
  if (row) {
    // Reclaim a cancelled slot. Only if it is still the same cancelled row,
    // so two people can't both reclaim it.
    const { data, error: e } = await db
      .from('delivery_assignments')
      .update({ ...mine, delivered_at: null, cancelled_at: null, created_at: now.toISOString() })
      .eq('id', row.id)
      .eq('cancelled_at', row.cancelled_at)
      .select('id');
    if (e) throw dbError(e);
    if (!data?.length) return taken();
  } else {
    const { error: e } = await db
      .from('delivery_assignments')
      .insert({ slot_key: k, delivery_date: date, family_id: family.family_id, ...mine });
    if (e?.code === '23505') return taken();
    if (e) throw dbError(e);
  }
  return ok({ ok: true, token });
}

// The caller's own active claim on { date, slot }, found by its token hash
// and checked against the slot. null when there is none.
async function ownClaim({ db, key }, { date, slot, token } = {}) {
  if (!isYmd(date) || typeof slot !== 'string' || typeof token !== 'string' || !TOKEN.test(token)) return null;
  const hash = hashToken(token);
  const { data, error } = await db
    .from('delivery_assignments')
    .select('id,slot_key,family_id,delivered_at')
    .eq('delivery_date', date)
    .eq('claim_token_hash', hash)
    .is('cancelled_at', null);
  if (error) throw dbError(error);
  const row = (data || []).find(r => r.slot_key === slotKey(date, r.family_id) && slotId(key, date, r.family_id) === slot);
  return row ? { row, hash } : null;
}

// Update the caller's own claim, only while it is still theirs and active.
async function updateOwn(db, { row, hash }, values, extra = q => q) {
  const { data, error } = await extra(
    db
      .from('delivery_assignments')
      .update(values)
      .eq('id', row.id)
      .eq('slot_key', row.slot_key)
      .eq('claim_token_hash', hash)
      .is('cancelled_at', null)
  ).select('id');
  if (error) throw dbError(error);
  return data?.length ? ok({ ok: true }) : fail(409, 'changed', 'This delivery just changed. Please reload the page.');
}

// POST cancel { date, slot, token } -> { ok }
export async function cancel(ctx, input = {}) {
  const own = await ownClaim(ctx, input);
  if (!own) return notYours();
  if (own.row.delivered_at) return fail(409, 'delivered', 'This delivery is already marked delivered.');
  const now = ctx.now || new Date();
  return updateOwn(ctx.db, own, { cancelled_at: now.toISOString() }, q => q.is('delivered_at', null));
}

// POST delivered { date, slot, token } -> { ok }
export async function markDelivered(ctx, input = {}) {
  const own = await ownClaim(ctx, input);
  if (!own) return notYours();
  if (own.row.delivered_at) return ok({ ok: true });
  const now = ctx.now || new Date();
  // Not ahead of the delivery day (a slip would also block cancelling).
  if (daysBetween(kitchenToday(now), input.date) > 0) {
    return fail(400, 'not_yet', 'You can mark it delivered on the delivery day.');
  }
  return updateOwn(ctx.db, own, { delivered_at: now.toISOString() });
}
