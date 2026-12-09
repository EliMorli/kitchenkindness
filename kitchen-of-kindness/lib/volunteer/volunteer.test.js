import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';

// lib/day.js and lib/pauses.js import their siblings without '.js' (Next
// resolves that, plain Node doesn't), so add the extension here, for the test
// process only.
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

const { createMemoryData } = await import('../data/memoryDb.js');
const { fakeSeed } = await import('../data/fakeSeed.js');
const { serverDb } = await import('../data/serverClient.js');
const { slotSecret } = await import('./secret.js');
const { addDays, slotId } = await import('./slots.js');
const { listDays, claim, cancel, markDelivered } = await import('./api.js');
const { volunteerGet, volunteerPost } = await import('./http.js');

const TODAY = '2026-12-09'; // a Wednesday
const NOW = new Date('2026-12-09T18:00:00Z'); // 10am in Los Angeles
const KEY = slotSecret({ ADMIN_SESSION_SECRET: 'test-only-secret' });
const sha256 = s => createHash('sha256').update(s).digest('hex');
const someToken = () => randomBytes(24).toString('base64url');

// Made-up families (lib/data/fakeSeed.js). On Wednesdays: 400, 404, 408, ...
// (every day) and the odd numbers 401-421 (423 is inactive) = 17 families.
// 401 becomes a pickup, 403 gets an "Apt 4" address segment.
function setup() {
  const seed = fakeSeed(new Date(2026, 11, 9));
  Object.assign(seed.families[1], { address: 'Pick up at kitchen', latitude: null, longitude: null });
  seed.families[3].address = '7 Test Way, Apt 4, Sampleton, CA 90001';
  const runner = createMemoryData({ seed });
  return { runner, ctx: { db: serverDb(runner), key: KEY, now: NOW } };
}

async function sheet(ctx, date = TODAY) {
  const r = await listDays(ctx, { from: date, to: date });
  assert.equal(r.status, 200);
  return r.body.days[0];
}

const volunteer = (date, familyId, name = 'Test Volunteer') => ({
  date, slot: slotId(KEY, date, familyId), name, phone: '(555) 010-9901'
});

test('the sheet shows only open/taken per slot, nothing private', async () => {
  const { ctx } = setup();
  const r = await listDays(ctx, { from: '2026-12-06', to: '2026-12-12' });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body), ['days']);
  // Sunday-Thursday only.
  assert.deepEqual(r.body.days.map(d => d.date), ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']);
  for (const day of r.body.days) {
    assert.deepEqual(Object.keys(day).sort(), ['date', 'slots', 'totals']);
    for (const s of day.slots) {
      assert.deepEqual(Object.keys(s).sort(), ['area', 'delivered', 'group', 'id', 'taken']);
      assert.match(s.id, /^[A-Za-z0-9_-]{16}$/);
    }
    // Sorted by group, ungrouped last.
    const groups = day.slots.map(s => s.group ?? Infinity);
    assert.deepEqual(groups, [...groups].sort((a, b) => a - b));
  }
  const wed = r.body.days[3];
  assert.deepEqual(wed.totals, { total: 17, filled: 0, delivered: 0, open: 17 });
  assert.ok(wed.slots.some(s => s.area === 'Pickup' && s.group === null));
  for (const s of wed.slots) assert.ok(['Testville', 'Sampleton', 'Demo Hills', 'Pickup'].includes(s.area), s.area);
  assert.equal(wed.slots.find(s => s.id === slotId(KEY, TODAY, 403)).area, 'Sampleton'); // not "Apt 4"
  // No address, unit, contact, instructions or notes anywhere (ids aside).
  const text = JSON.stringify(r.body.days.map(d => ({ ...d, slots: d.slots.map(({ id, ...s }) => s) })));
  for (const bad of ['Example Ave', 'Sample St', 'Testing Blvd', 'Placeholder', 'Demo Dr', 'Mockingbird', 'Test Way',
    'Apt', 'Pick up', 'doorbell', 'Leave at', 'nuts', '555', '9000', '34.1', '-118']) {
    assert.ok(!text.includes(bad), `response contains ${bad}`);
  }
  // Ids are per date and per key: the same family never shares one.
  const ids = r.body.days.flatMap(d => d.slots.map(s => s.id));
  assert.equal(new Set(ids).size, ids.length);
  const other = await listDays({ ...ctx, key: slotSecret({ ADMIN_SESSION_SECRET: 'another-secret' }) }, { from: TODAY, to: TODAY });
  assert.ok(other.body.days[0].slots.every(s => !ids.includes(s.id)));
});

test('the sheet follows the old homepage rule: active, on schedule, not paused', async () => {
  const { runner, ctx } = setup();
  runner.tables.family_pauses.push({
    id: 1, family_id: 400, kind: 'day', day_name: 'Wednesday', start_date: TODAY, end_date: TODAY, reason: 'Test'
  });
  const wed = await sheet(ctx);
  assert.equal(wed.totals.total, 16);
  assert.ok(!wed.slots.some(s => s.id === slotId(KEY, TODAY, 400)), 'paused');
  assert.ok(!wed.slots.some(s => s.id === slotId(KEY, TODAY, 423)), 'inactive');
  assert.ok(!wed.slots.some(s => s.id === slotId(KEY, TODAY, 402)), 'not a Wednesday family');
  // 2026-11-29 is an everyone date: all 23 active families.
  assert.equal((await sheet(ctx, '2026-11-29')).totals.total, 23);
});

test('claiming takes the slot; only the token hash is stored; a second claim gets 409', async () => {
  const { runner, ctx } = setup();
  const input = volunteer(TODAY, 405);
  const r = await claim(ctx, input);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['ok', 'token']);
  assert.match(r.body.token, /^[A-Za-z0-9_-]{32}$/);

  const wed = await sheet(ctx);
  const { area, taken, delivered } = wed.slots.find(s => s.id === input.slot);
  assert.deepEqual({ area, taken, delivered }, { area: 'Demo Hills', taken: true, delivered: false });
  assert.deepEqual(wed.totals, { total: 17, filled: 1, delivered: 0, open: 16 });

  const rows = runner.tables.delivery_assignments;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].slot_key, '2026-12-09-405'); // the existing format
  assert.equal(rows[0].delivery_date, TODAY);
  assert.equal(rows[0].family_id, 405);
  assert.equal(rows[0].volunteer_name, 'Test Volunteer');
  assert.equal(rows[0].volunteer_phone, '(555) 010-9901');
  assert.equal(rows[0].claim_token_hash, sha256(r.body.token));
  assert.ok(!JSON.stringify(runner.tables).includes(r.body.token), 'raw token never stored');

  const again = await claim(ctx, { ...input, name: 'Second Tester' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'taken');
  assert.equal(rows[0].volunteer_name, 'Test Volunteer');
});

test('two people claiming the same slot at once: exactly one gets it', async () => {
  const { runner, ctx } = setup();
  const fresh = await Promise.all([claim(ctx, volunteer(TODAY, 407, 'A Tester')), claim(ctx, volunteer(TODAY, 407, 'B Tester'))]);
  assert.deepEqual(fresh.map(r => r.status).sort(), [200, 409]);

  const winner = fresh.find(r => r.status === 200);
  assert.equal((await cancel(ctx, { date: TODAY, slot: slotId(KEY, TODAY, 407), token: winner.body.token })).status, 200);
  const reclaim = await Promise.all([claim(ctx, volunteer(TODAY, 407, 'C Tester')), claim(ctx, volunteer(TODAY, 407, 'D Tester'))]);
  assert.deepEqual(reclaim.map(r => r.status).sort(), [200, 409]);
  assert.equal(runner.tables.delivery_assignments.length, 1);
  assert.equal(runner.tables.delivery_assignments[0].claim_token_hash, sha256(reclaim.find(r => r.status === 200).body.token));
});

test('cancel reopens the slot, and someone else can claim it again', async () => {
  const { runner, ctx } = setup();
  const input = volunteer(TODAY, 409);
  const first = await claim(ctx, input);
  const c = await cancel(ctx, { date: TODAY, slot: input.slot, token: first.body.token });
  assert.deepEqual(c, { status: 200, body: { ok: true } });
  assert.equal((await sheet(ctx)).slots.find(s => s.id === input.slot).taken, false);
  assert.equal(runner.tables.delivery_assignments[0].cancelled_at, NOW.toISOString());

  const second = await claim({ ...ctx, now: new Date('2026-12-09T19:00:00.000Z') }, { ...input, name: 'Other Tester', phone: '(555) 010-9902' });
  assert.equal(second.status, 200);
  const rows = runner.tables.delivery_assignments;
  assert.equal(rows.length, 1, 'the cancelled row is reused');
  assert.equal(rows[0].volunteer_name, 'Other Tester');
  assert.equal(rows[0].volunteer_phone, '(555) 010-9902');
  assert.equal(rows[0].cancelled_at, null);
  assert.equal(rows[0].delivered_at, null);
  assert.equal(rows[0].created_at, '2026-12-09T19:00:00.000Z');
  assert.equal(rows[0].claim_token_hash, sha256(second.body.token));
  assert.equal((await sheet(ctx)).slots.find(s => s.id === input.slot).taken, true);
  // The first volunteer's token no longer works.
  assert.equal((await cancel(ctx, { date: TODAY, slot: input.slot, token: first.body.token })).status, 403);
  assert.equal(rows[0].cancelled_at, null);
});

test('only the token holder can cancel or mark delivered', async () => {
  const { runner, ctx } = setup();
  const mine = await claim(ctx, volunteer(TODAY, 411));
  const theirs = await claim(ctx, volunteer(TODAY, 413, 'Other Tester'));
  const slot = slotId(KEY, TODAY, 411);
  for (const token of [someToken(), 'not-a-token', '', null, theirs.body.token]) {
    for (const action of [cancel, markDelivered]) {
      const r = await action(ctx, { date: TODAY, slot, token });
      assert.equal(r.status, 403, String(token));
      assert.equal(r.body.error, 'not_yours');
    }
  }
  // Right token, wrong slot or date.
  assert.equal((await cancel(ctx, { date: TODAY, slot: slotId(KEY, TODAY, 413), token: mine.body.token })).status, 403);
  assert.equal((await cancel(ctx, { date: '2026-12-10', slot, token: mine.body.token })).status, 403);
  assert.ok(runner.tables.delivery_assignments.every(r => r.cancelled_at == null && r.delivered_at == null));
  assert.equal((await cancel(ctx, { date: TODAY, slot, token: mine.body.token })).status, 200);
});

test('mark delivered', async () => {
  const { runner, ctx } = setup();
  const input = volunteer(TODAY, 415);
  const { body } = await claim(ctx, input);
  const own = { date: TODAY, slot: input.slot, token: body.token };
  assert.deepEqual(await markDelivered(ctx, own), { status: 200, body: { ok: true } });
  const wed = await sheet(ctx);
  assert.deepEqual(
    (({ taken, delivered }) => ({ taken, delivered }))(wed.slots.find(s => s.id === input.slot)),
    { taken: true, delivered: true }
  );
  assert.equal(wed.totals.delivered, 1);
  assert.equal(runner.tables.delivery_assignments[0].delivered_at, NOW.toISOString());
  assert.equal((await markDelivered(ctx, own)).status, 200, 'again is fine');
  // A delivered claim can't be cancelled (that would reopen the slot).
  const c = await cancel(ctx, own);
  assert.equal(c.status, 409);
  assert.equal(c.body.error, 'delivered');

  // A cancelled claim can't be marked delivered.
  const other = volunteer(TODAY, 417);
  const second = await claim(ctx, other);
  const gone = { date: TODAY, slot: other.slot, token: second.body.token };
  assert.equal((await cancel(ctx, gone)).status, 200);
  assert.equal((await markDelivered(ctx, gone)).status, 403);
  assert.equal(runner.tables.delivery_assignments[1].delivered_at ?? null, null);
});

test('claim dates: Sunday-Thursday, from today in Los Angeles, at most 120 days ahead', async () => {
  const { ctx } = setup();
  const tryDate = async (date, c = ctx) => (await claim(c, volunteer(date, 400))).body.error || 'ok';
  assert.equal(await tryDate('2026-12-08'), 'past');
  assert.equal(await tryDate('2026-12-11'), 'bad_date'); // Friday
  assert.equal(await tryDate('2026-12-12'), 'bad_date'); // Saturday
  assert.equal(await tryDate('2026-02-30'), 'bad_date');
  assert.equal(await tryDate('tomorrow'), 'bad_date');
  assert.equal(await tryDate(undefined), 'bad_date');
  assert.equal(addDays(TODAY, 120), '2027-04-08'); // a Thursday
  assert.equal(await tryDate('2027-04-08'), 'ok');
  assert.equal(await tryDate('2027-04-11'), 'too_far'); // Sunday, 123 days

  // "Today" is Los Angeles time, not the server's or UTC.
  const evening = { ...ctx, now: new Date('2026-12-10T05:00:00Z') }; // Dec 9, 9pm in LA
  assert.equal(await tryDate(TODAY, { ...evening, db: setup().ctx.db }), 'ok');
  const afterMidnight = { ...ctx, now: new Date('2026-12-10T08:30:00Z') }; // Dec 10, 00:30 in LA
  assert.equal(await tryDate(TODAY, { ...afterMidnight, db: setup().ctx.db }), 'past');
});

test('claim input: name, phone and slot are checked', async () => {
  const { runner, ctx } = setup();
  const input = volunteer(TODAY, 419);
  const err = async patch => (await claim(ctx, { ...input, ...patch })).body.error;
  assert.equal(await err({ name: '   ' }), 'bad_name');
  assert.equal(await err({ name: 'x'.repeat(81) }), 'bad_name');
  assert.equal(await err({ name: 42 }), 'bad_name');
  assert.equal(await err({ phone: '555' }), 'bad_phone');
  assert.equal(await err({ phone: '5'.repeat(31) }), 'bad_phone');
  assert.equal(await err({ slot: 'AAAAAAAAAAAAAAAA' }), 'no_slot');
  assert.equal(await err({ slot: slotId(KEY, TODAY, 402) }), 'no_slot'); // 402 isn't on Wednesdays
  assert.equal(await err({ slot: slotId(KEY, '2026-12-07', 419) }), 'no_slot'); // another day's id
  assert.equal(runner.tables.delivery_assignments.length, 0);
  const r = await claim(ctx, { ...input, name: '  Test\u0000  Volunteer ', phone: ' (555) 010-9901\n' });
  assert.equal(r.status, 200);
  assert.equal(runner.tables.delivery_assignments[0].volunteer_name, 'Test Volunteer');
  assert.equal(runner.tables.delivery_assignments[0].volunteer_phone, '(555) 010-9901');
});

test('claims from before tokens (no hash) can only be changed by organizers', async () => {
  const { runner, ctx } = setup();
  const legacy = {
    id: 50, slot_key: '2026-12-09-421', delivery_date: TODAY, family_id: 421, volunteer_name: 'Legacy Tester',
    volunteer_phone: '(555) 010-9903', created_at: '2026-12-01T10:00:00.000Z', delivered_at: null, cancelled_at: null,
    claim_token_hash: null
  };
  runner.tables.delivery_assignments.push({ ...legacy });
  const slot = slotId(KEY, TODAY, 421);
  assert.equal((await sheet(ctx)).slots.find(s => s.id === slot).taken, true);
  for (const token of [someToken(), sha256('x').slice(0, 32)]) {
    assert.equal((await cancel(ctx, { date: TODAY, slot, token })).status, 403);
    assert.equal((await markDelivered(ctx, { date: TODAY, slot, token })).status, 403);
  }
  assert.equal((await claim(ctx, volunteer(TODAY, 421))).status, 409);
  assert.deepEqual(runner.tables.delivery_assignments, [legacy]);
});

test('date range and the volunteer count', async () => {
  const { ctx } = setup();
  const range = async (from, to) => (await listDays(ctx, { from, to })).status;
  assert.equal(await range('2026-12-10', '2026-12-09'), 400);
  assert.equal(await range('2026-12-09', 'later'), 400);
  assert.equal(await range(undefined, TODAY), 400);
  assert.equal(await range('2026-01-01', addDays('2026-01-01', 399)), 200); // 400 days
  assert.equal(await range('2026-01-01', addDays('2026-01-01', 400)), 400);

  await claim(ctx, volunteer(TODAY, 401, 'Test Volunteer'));
  await claim(ctx, volunteer(TODAY, 403, ' test volunteer'));
  await claim(ctx, volunteer('2026-12-10', 400, 'Other Tester'));
  const both = await listDays(ctx, { from: TODAY, to: '2026-12-10' });
  // No per-volunteer count (it would let anyone test whether a name is signed up).
  assert.deepEqual(Object.keys(both.body), ['days']);
  for (const name of ['Tester', 'Test Volunteer', 'test volunteer', '555']) assert.ok(!JSON.stringify(both.body).includes(name), name);
});

test('slot key: from ADMIN_SESSION_SECRET, a dev key only in fake mode', () => {
  assert.equal(slotSecret({}), null);
  assert.equal(slotSecret({ DATA_FAKE: '0' }), null);
  assert.equal(slotSecret({ DATA_FAKE: '1' }).length, 32);
  assert.equal(slotSecret({ ADMIN_SESSION_SECRET: 'a' }).length, 32);
  assert.ok(!slotSecret({ ADMIN_SESSION_SECRET: 'a' }).equals(slotSecret({ ADMIN_SESSION_SECRET: 'b' })));
  assert.ok(!slotSecret({ ADMIN_SESSION_SECRET: 'a', DATA_FAKE: '1' }).equals(slotSecret({ DATA_FAKE: '1' })));
});

test('routes: no-store JSON, cross-site POSTs refused, 503 without a database', async () => {
  const saved = { ...process.env };
  try {
    process.env.DATA_FAKE = '1';
    delete process.env.ADMIN_SESSION_SECRET;
    const res = await volunteerGet(listDays)(new Request(`http://localhost/api/volunteer?from=${TODAY}&to=${TODAY}`));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal((await res.json()).days[0].date, TODAY);

    const post = (headers, body = '{}') =>
      volunteerPost(claim)(new Request('http://localhost/api/volunteer/claim', {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body
      }));
    assert.equal((await post({ 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await post({ origin: 'https://elsewhere.example' })).status, 403);
    assert.equal((await post({}, 'not json')).status, 400);
    assert.equal((await post({}, '[]')).status, 400);
    const bad = await post({ origin: 'http://localhost' }, JSON.stringify({ date: '2026-12-11' }));
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'bad_date');

    delete process.env.DATA_FAKE;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const off = await volunteerGet(listDays)(new Request(`http://localhost/api/volunteer?from=${TODAY}&to=${TODAY}`));
    assert.equal(off.status, 503);
    assert.equal((await off.json()).error, 'not_configured');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('a future delivery cannot be marked delivered (it would also block cancelling)', async () => {
  const { ctx } = setup();
  const input = volunteer('2026-12-10', 400, 'Test Volunteer');
  const r = await claim(ctx, input);
  const own = { date: input.date, slot: input.slot, token: r.body.token };
  assert.equal((await markDelivered(ctx, own)).status, 400);
  assert.equal((await cancel(ctx, own)).status, 200);
});

test('the public area is only ever the town before the state or ZIP', async () => {
  const { slotArea } = await import('./slots.js');
  const a = address => slotArea({ address, latitude: 1, longitude: 1 });
  assert.equal(a('6011 Example Ave, Valley Glen, CA 91401'), 'Valley Glen');
  assert.equal(a('6011 Example Ave, Apt 12, Valley Glen, CA 91401, USA'), 'Valley Glen');
  assert.equal(a('14520 Sample Blvd, Sherman Oaks 91403'), 'Sherman Oaks');
  assert.equal(a('12413 Test St, Los Angeles CA 91606'), 'Los Angeles');
  // Care-of names and instructions typed into an address never show.
  assert.equal(a('123 Example St, c/o Test Person, Testville, CA 90000'), 'Testville');
  assert.equal(a('123 Example St, Call Test Person On Arrival, Testville'), '');
  assert.equal(a('123 Example St, Back House'), '');
  assert.equal(a('123 Example St, CA 90000'), '');
});
