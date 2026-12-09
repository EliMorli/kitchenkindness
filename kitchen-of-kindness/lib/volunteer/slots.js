// The public volunteer sheet: which deliveries exist on a date and whether
// each is open, taken or delivered. A slot is shown with an opaque id (an
// HMAC of the date and family number, not reversible) and a coarse label
// (group number + city/area, or "Pickup"); never the family number, address,
// unit, contact, notes, coordinates or who took it. Server only.

import { createHmac } from 'node:crypto';
import { onSchedule } from '../day.js';
import { formatAddress } from '../format.js';
import { computeGroups, isPickup } from '../groups.js';
import { attachPauses, isDayPaused } from '../pauses.js';
import { DAY_NAMES } from '../weeks.js';

// --- Dates as 'YYYY-MM-DD' strings (UTC arithmetic, so the server's time
// zone never shifts a day) ---

const DAY_MS = 24 * 60 * 60 * 1000;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

// Midnight UTC in ms, or null for anything but a real calendar date.
function ymdTime(s) {
  const m = typeof s === 'string' ? YMD.exec(s) : null;
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(t).toISOString().slice(0, 10) === s ? t : null;
}

export const isYmd = s => ymdTime(s) != null;
export const weekday = s => new Date(ymdTime(s)).getUTCDay();
export const isKitchenDay = s => isYmd(s) && weekday(s) <= 4; // Sunday-Thursday
export const addDays = (s, n) => new Date(ymdTime(s) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((ymdTime(b) - ymdTime(a)) / DAY_MS);

// Today in Los Angeles (the kitchen's day), whatever the server's time zone.
export function kitchenToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const part = type => parts.find(p => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// --- Slots ---

// delivery_assignments.slot_key, unchanged from the old page.
export const slotKey = (date, familyId) => `${date}-${familyId}`;

export const slotId = (key, date, familyId) =>
  createHmac('sha256', key).update(`${date}|${familyId}`).digest('base64url').slice(0, 16);

// The town, and only the town: the part written just before the state or
// ZIP ("…, Valley Glen, CA 91401" or "…, Sherman Oaks 91403"). Other text
// typed into an address (a care-of name, an instruction, a unit) is never
// shown; an address with no state or ZIP part gets no area.
const TOWN = /^[A-Za-z][A-Za-z .'-]{1,38}$/;
export function slotArea(family) {
  if (isPickup(family)) return 'Pickup';
  const parts = String(formatAddress(family.address) || '')
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    const rest = parts[i]
      .replace(/\s*\b\d{5}(-\d{4})?$/, '')
      .replace(/\s*\b(CA|California)\.?$/i, '')
      .trim();
    if (rest === parts[i]) continue; // no state or ZIP in this part
    // "Los Angeles CA 90001": the town is in the same part.
    const town = rest || (i >= 2 ? parts[i - 1] : '');
    return TOWN.test(town) && town.split(' ').length <= 4 ? town : '';
  }
  return '';
}

// Families on a date's sheet: exactly the old homepage rule (active families
// on schedule that day and not paused), grouped over that list and sorted by
// group then family number. `families` are active and carry their pauses.
export function familiesOn(families, date) {
  const dayName = DAY_NAMES[weekday(date)];
  const list = families.filter(f => onSchedule(f, dayName, date) && !isDayPaused(f, date));
  const groups = computeGroups(list);
  return list
    .map(f => ({ ...f, group: groups.get(f.family_id) ?? null }))
    .sort((a, b) => {
      const ag = a.group ?? Infinity;
      const bg = b.group ?? Infinity;
      if (ag !== bg) return ag - bg;
      return Number(a.family_id) - Number(b.family_id);
    });
}

// Everything the public page gets for one slot. Keep it this small.
export function publicSlot(key, date, family, claim) {
  return {
    id: slotId(key, date, family.family_id),
    group: family.group ?? null,
    area: slotArea(family),
    taken: !!claim,
    delivered: !!claim?.delivered_at
  };
}

// One day's sheet. `claims` maps slot_key -> active (not cancelled) claim.
export function daySheet(key, date, families, claims) {
  const slots = familiesOn(families, date).map(f => publicSlot(key, date, f, claims.get(slotKey(date, f.family_id))));
  const filled = slots.filter(s => s.taken).length;
  const delivered = slots.filter(s => s.delivered).length;
  return { date, slots, totals: { total: slots.length, filled, delivered, open: slots.length - filled } };
}

// --- Database (serverDb from lib/data/serverClient.js) ---

const PAGE = 1000;

export const dbError = e => Object.assign(new Error(e?.message || 'Database error'), { code: e?.code || '' });

// Every row a select matches, a page at a time in id order (one response is
// capped at 1000 rows). `query` builds a fresh select each time.
async function selectAll(query) {
  const rows = [];
  for (let last = 0; ;) {
    const { data, error } = await query().gt('id', last).order('id').limit(PAGE);
    if (error) throw dbError(error);
    if (!data?.length) return rows;
    rows.push(...data);
    last = data[data.length - 1].id;
  }
}

// Active families with just what the sheet needs, pauses attached.
export async function loadFamilies(db) {
  const rows = await selectAll(() =>
    db.from('families').select('id,family_id,address,delivery_days,latitude,longitude').eq('active', true)
  );
  return attachPauses(db, rows);
}

// Active (not cancelled) claims dated from..to, as slot_key -> row.
export async function loadClaims(db, from, to) {
  const rows = await selectAll(() =>
    db
      .from('delivery_assignments')
      .select('id,slot_key,volunteer_name,delivered_at')
      .is('cancelled_at', null)
      .gte('delivery_date', from)
      .lte('delivery_date', to)
  );
  return new Map(rows.map(r => [r.slot_key, r]));
}
