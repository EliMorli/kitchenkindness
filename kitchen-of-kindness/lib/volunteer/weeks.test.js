import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';

// The route files import lib modules without '.js' (Next resolves that, plain
// Node doesn't), so add the extension here, for the test process only.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (err) {
      if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !/^\.\.?\//.test(specifier)) throw err;
      return next(`${specifier}.js`, context);
    }
  }
});

// Route tests below use the in-memory fake database, never a real one.
process.env.DATA_FAKE = '1';

const { createMemoryData } = await import('../data/memoryDb.js');
const { fakeSeed } = await import('../data/fakeSeed.js');
const { serverDb } = await import('../data/serverClient.js');
const { publicWeek, signup, cancel, weekToday } = await import('./weeks.js');

const NOW = new Date('2026-12-09T18:00:00Z'); // Wednesday, 10am in Los Angeles
const sha256 = s => createHash('sha256').update(s).digest('hex');
const someToken = () => randomBytes(24).toString('base64url');
const me = { name: 'Test Volunteer', phone: '(555) 010-4200' };

// Made-up data (lib/data/fakeSeed.js): 'test-week' has days 1-7 =
// 2026-12-09..15, capacity 3 each. Adds a closed week and another open week
// (day 8) to check sign-ups stay inside their own week.
function setup({ now = NOW } = {}) {
  const seed = fakeSeed(new Date(2026, 11, 9));
  seed.volunteer_weeks.push(
    { id: 2, slug: 'closed-week', title: 'Closed', subtitle: '', emoji: '🔒', start_date: '2026-12-09', end_date: '2026-12-09', active: false },
    { id: 3, slug: 'other-week', title: 'Other', subtitle: '', emoji: '🧪', start_date: '2026-12-10', end_date: '2026-12-10', active: true }
  );
  seed.volunteer_week_days.push(
    { id: 8, week_id: 3, date: '2026-12-10', capacity: 3, note: '', time_label: '' },
    { id: 9, week_id: 2, date: '2026-12-09', capacity: 3, note: '', time_label: '' }
  );
  // Day 7 is the big unlimited day.
  seed.volunteer_week_days[6].capacity = null;
  const runner = createMemoryData({ seed, now: () => now });
  return { runner, ctx: { db: serverDb(runner), now } };
}

const join = (ctx, dayId, who = me, slug = 'test-week') => signup(ctx, { slug, dayId, ...who });
const day = (w, id) => w.days.find(d => d.id === id);

test('the public week has counts only: no names, phones or tokens', async () => {
  const { ctx } = setup();
  const r = await join(ctx, 2);
  assert.equal(r.status, 200);
  await join(ctx, 2, { name: 'Other Example', phone: '555-0177' });
  const gone = await join(ctx, 3, { name: 'Cancel Example', phone: '555-0188' });
  assert.equal((await cancel(ctx, { slug: 'test-week', signupId: gone.body.signupId, token: gone.body.token })).status, 200);

  const w = await publicWeek(ctx, 'test-week');
  assert.deepEqual(w.week, {
    slug: 'test-week', title: 'Test Week', subtitle: 'Made-up special week', emoji: '🧪',
    start_date: '2026-12-09', end_date: '2026-12-15', active: true
  });
  assert.equal(w.today, '2026-12-09');
  assert.deepEqual(w.days.map(d => d.date), [
    '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15'
  ]);
  for (const d of w.days) assert.deepEqual(Object.keys(d), ['id', 'date', 'capacity', 'time_label', 'note', 'taken']);
  assert.deepEqual(w.days.map(d => d.taken), [0, 2, 0, 0, 0, 0, 0], 'cancelled sign-ups are not counted');
  assert.equal(day(w, 7).capacity, null);
  const text = JSON.stringify(w);
  for (const leak of ['Test Volunteer', 'Other Example', 'Cancel Example', '555', 'volunteer', 'token', r.body.token, sha256(r.body.token)]) {
    assert.ok(!text.includes(leak), `public week must not include ${leak}`);
  }
});

test('unknown or malformed slugs are not found', async () => {
  const { ctx } = setup();
  assert.equal(await publicWeek(ctx, 'no-such-week'), null);
  assert.equal(await publicWeek(ctx, ''), null);
  assert.equal(await publicWeek(ctx, { slug: 'test-week' }), null);
  assert.equal((await join(ctx, 1, me, 'no-such-week')).status, 404);
  // A closed week still shows (the page says it is closed).
  assert.equal((await publicWeek(ctx, 'closed-week')).week.active, false);
});

test('signing up stores the name, phone and a token hash, and returns the token once', async () => {
  const { runner, ctx } = setup();
  const r = await join(ctx, '1', { name: '  Test \n Volunteer ', phone: ' 555-0142 ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.match(r.body.token, /^[A-Za-z0-9_-]{32}$/);
  const row = runner.tables.volunteer_week_signups.find(s => s.id === r.body.signupId);
  assert.equal(row.day_id, 1);
  assert.equal(row.volunteer_name, 'Test Volunteer');
  assert.equal(row.volunteer_phone, '555-0142');
  assert.equal(row.claim_token_hash, sha256(r.body.token));
  assert.equal(row.cancelled_at ?? null, null); // unset in memory, NULL in Postgres
  assert.ok(!JSON.stringify(runner.tables).includes(r.body.token), 'the token itself is never stored');
  // A second sign-up gets a different token.
  const again = await join(ctx, 1, { name: 'Other Example', phone: '555-0177' });
  assert.notEqual(again.body.token, r.body.token);
  assert.equal(day(await publicWeek(ctx, 'test-week'), 1).taken, 2);
});

test('bad input is refused before touching the sheet', async () => {
  const { runner, ctx } = setup();
  const code = async input => (await signup(ctx, { slug: 'test-week', dayId: 1, ...me, ...input })).body.error;
  assert.equal(await code({ name: '' }), 'bad_name');
  assert.equal(await code({ name: '   ' }), 'bad_name');
  assert.equal(await code({ name: 'x'.repeat(81) }), 'bad_name');
  assert.equal(await code({ name: 42 }), 'bad_name');
  assert.equal(await code({ phone: '555-01' }), 'bad_phone');
  assert.equal(await code({ phone: '5'.repeat(31) }), 'bad_phone');
  assert.equal(await code({ phone: null }), 'bad_phone');
  assert.equal(await code({ dayId: 'abc' }), 'bad_day');
  assert.equal(await code({ dayId: -1 }), 'bad_day');
  assert.equal(await code({ dayId: 1.5 }), 'bad_day');
  assert.equal(await code({ dayId: undefined }), 'bad_day');
  assert.equal((await signup(ctx, { slug: 'test-week', dayId: 1, ...me, name: 'x'.repeat(80) })).status, 200);
  assert.equal(runner.tables.volunteer_week_signups.length, 1);
});

test('a full day refuses more sign-ups; an unlimited day never fills', async () => {
  const { runner, ctx } = setup();
  for (let i = 0; i < 3; i++) assert.equal((await join(ctx, 4, { name: `Example ${i}`, phone: `555-01${i}0` })).status, 200);
  const full = await join(ctx, 4);
  assert.equal(full.status, 409);
  assert.equal(full.body.error, 'full');
  assert.ok(full.body.message);
  assert.equal(runner.tables.volunteer_week_signups.length, 3);

  // A cancelled spot opens up again.
  const first = runner.tables.volunteer_week_signups[0];
  first.cancelled_at = '2026-12-09T17:00:00.000Z';
  assert.equal((await join(ctx, 4)).status, 200);
  assert.equal(day(await publicWeek(ctx, 'test-week'), 4).taken, 3);

  for (let i = 0; i < 8; i++) assert.equal((await join(ctx, 7, { name: `Example ${i}`, phone: `555-01${i}1` })).status, 200);
  assert.equal(day(await publicWeek(ctx, 'test-week'), 7).taken, 8);
});

test('past days, closed weeks and other weeks\' days are refused', async () => {
  // Dec 10, 9pm in Los Angeles (already Dec 11 in UTC): Dec 9 has passed,
  // Dec 10 is still today.
  const later = new Date('2026-12-11T05:00:00Z');
  assert.equal(weekToday(later), '2026-12-10');
  const { ctx } = setup({ now: later });
  const past = await join(ctx, 1);
  assert.equal(past.status, 400);
  assert.equal(past.body.error, 'past');
  assert.equal((await join(ctx, 2)).status, 200, 'today (Los Angeles) is still open');

  const closed = await join(ctx, 9, me, 'closed-week');
  assert.equal(closed.status, 409);
  assert.equal(closed.body.error, 'closed');

  const other = await join(ctx, 8, me, 'test-week');
  assert.equal(other.status, 404);
  assert.equal(other.body.error, 'no_day');
  assert.equal((await join(ctx, 999)).body.error, 'no_day');
});

test('only the token holder can cancel, once, within the right week', async () => {
  const { runner, ctx } = setup();
  const mine = await join(ctx, 5);
  const theirs = await join(ctx, 5, { name: 'Other Example', phone: '555-0177' });
  const elsewhere = await join(ctx, 8, me, 'other-week');
  const { signupId, token } = mine.body;
  const tryCancel = input => cancel(ctx, { slug: 'test-week', signupId, token, ...input });

  for (const input of [
    { token: someToken() }, // wrong token
    { token: theirs.body.token }, // someone else's token
    { token: 'short' },
    { token: undefined },
    { token: { $ne: null } },
    { signupId: theirs.body.signupId }, // my token, their sign-up
    { signupId: 'abc' },
    { slug: 'other-week' }, // my sign-up, but not that week
    { slug: 'no-such-week' }
  ]) {
    const r = await tryCancel(input);
    assert.equal(r.status, 403, JSON.stringify(input));
    assert.equal(r.body.error, 'not_yours');
  }
  assert.equal(
    (await cancel(ctx, { slug: 'test-week', signupId: elsewhere.body.signupId, token: elsewhere.body.token })).status,
    403,
    "another week's sign-up can't be cancelled through this week"
  );
  assert.equal(runner.tables.volunteer_week_signups.filter(s => s.cancelled_at).length, 0);

  const done = await tryCancel({ signupId: String(signupId) });
  assert.equal(done.status, 200);
  assert.deepEqual(done.body, { ok: true });
  const row = runner.tables.volunteer_week_signups.find(s => s.id === signupId);
  assert.equal(row.cancelled_at, NOW.toISOString());
  assert.equal(runner.tables.volunteer_week_signups.find(s => s.id === theirs.body.signupId).cancelled_at ?? null, null);
  assert.equal(day(await publicWeek(ctx, 'test-week'), 5).taken, 1);
  assert.equal((await tryCancel({})).status, 403, 'already cancelled');
});

test('old sign-ups without a token hash can only be changed by organizers', async () => {
  const { runner, ctx } = setup();
  runner.tables.volunteer_week_signups.push({
    id: 50, day_id: 6, volunteer_name: 'Old Example', volunteer_phone: '555-0199', created_at: '2026-12-01T10:00:00.000Z',
    cancelled_at: null, claim_token_hash: null
  });
  assert.equal(day(await publicWeek(ctx, 'test-week'), 6).taken, 1);
  assert.equal((await cancel(ctx, { slug: 'test-week', signupId: 50, token: someToken() })).status, 403);
  assert.equal(runner.tables.volunteer_week_signups[0].cancelled_at, null);
});

// --- Routes (app/api/weeks/*) against the fake database ---

const { GET } = await import('../../app/api/weeks/[slug]/route.js');
const { POST: SIGNUP } = await import('../../app/api/weeks/[slug]/signup/route.js');
const { POST: CANCEL } = await import('../../app/api/weeks/[slug]/cancel/route.js');

const call = (handler, slug, { method = 'GET', body, headers = {} } = {}) =>
  handler(
    new Request(`https://kok.example.test/api/weeks/${slug}`, {
      method,
      headers: { host: 'kok.example.test', ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    }),
    { params: Promise.resolve({ slug }) }
  );

test('routes: public sheet, sign up and cancel, never cached', async () => {
  const res = await call(GET, 'test-week');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const w = await res.json();
  assert.equal(w.days.length, 7);
  // The fake seed starts on the server's local today; its last day is in the
  // future in any time zone.
  const dayId = w.days[6].id;

  const missing = await call(GET, 'no-such-week');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'not_found');

  const origin = { origin: 'https://kok.example.test', 'sec-fetch-site': 'same-origin' };
  const joined = await call(SIGNUP, 'test-week', { method: 'POST', headers: origin, body: { dayId, ...me } });
  assert.equal(joined.status, 200);
  assert.equal(joined.headers.get('cache-control'), 'no-store');
  const { ok, token, signupId } = await joined.json();
  assert.equal(ok, true);
  assert.equal((await (await call(GET, 'test-week')).json()).days[6].taken, 1);

  const bad = await call(SIGNUP, 'test-week', { method: 'POST', headers: origin, body: { dayId, ...me, phone: '1' } });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(await bad.json()), ['error', 'message']);

  const done = await call(CANCEL, 'test-week', { method: 'POST', headers: origin, body: { signupId, token } });
  assert.equal(done.status, 200);
  assert.equal((await (await call(GET, 'test-week')).json()).days[6].taken, 0);
});

test('routes: cross-site and malformed posts are refused', async () => {
  for (const handler of [SIGNUP, CANCEL]) {
    const crossSite = await call(handler, 'test-week', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' }, body: {} });
    assert.equal(crossSite.status, 403);
    assert.equal((await crossSite.json()).error, 'forbidden');
    const otherOrigin = await call(handler, 'test-week', { method: 'POST', headers: { origin: 'https://evil.example.test' }, body: {} });
    assert.equal(otherOrigin.status, 403);
    for (const body of ['not json', '[1]', 'null']) {
      const r = await call(handler, 'test-week', { method: 'POST', body });
      assert.equal(r.status, 400, body);
      assert.equal((await r.json()).error, 'bad_json');
    }
  }
  // The slug comes from the URL, not the body.
  const r = await call(SIGNUP, 'no-such-week', { method: 'POST', body: { slug: 'test-week', dayId: 1, ...me } });
  assert.equal(r.status, 404);
});

test('many sign-ups at once never overfill a day', async () => {
  const { runner, ctx } = setup();
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) => join(ctx, 1, { name: `Tester ${i}`, phone: `(555) 010-42${i}0` }))
  );
  assert.equal(results.filter(r => r.status === 200).length, 3);
  assert.ok(results.filter(r => r.status !== 200).every(r => r.status === 409 && r.body.error === 'full'));
  const active = runner.tables.volunteer_week_signups.filter(s => s.day_id === 1 && s.cancelled_at == null);
  assert.equal(active.length, 3);
});
