import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSpec } from './spec.js';
import { createMemoryData } from './memoryDb.js';
import { fakeSeed } from './fakeSeed.js';
import { organizerDb } from './client.js';

const ok = s => {
  const r = checkSpec(s);
  assert.ok(r.ok, r.error);
  return r.spec;
};

test('only known tables, columns, filters and shapes are accepted', () => {
  assert.equal(checkSpec({ table: 'mail_settings', action: 'select' }).ok, false);
  assert.equal(checkSpec({ table: 'families', action: 'drop' }).ok, false);
  assert.equal(checkSpec({ table: 'families', action: 'select', columns: 'address,secret' }).ok, false);
  // No embedded resources / joins.
  assert.equal(checkSpec({ table: 'families', action: 'select', columns: 'family_id,delivery_assignments(*)' }).ok, false);
  assert.equal(checkSpec({ table: 'families', action: 'select', filters: [['like', 'address', '%a%']] }).ok, false);
  assert.equal(checkSpec({ table: 'families', action: 'select', filters: [['eq', 'address', { x: 1 }]] }).ok, false);
  assert.equal(checkSpec({ table: 'families', action: 'update', values: { notes: 'x' } }).ok, false, 'update needs a filter');
  assert.equal(checkSpec({ table: 'families', action: 'delete' }).ok, false, 'delete needs a filter');
  assert.equal(checkSpec({ table: 'families', action: 'insert', values: { family_id: 1, evil: 2 } }).ok, false);
  // The server-only claim token can't be read, filtered on or written.
  assert.equal(checkSpec({ table: 'delivery_assignments', action: 'select', columns: 'claim_token_hash' }).ok, false);
  assert.equal(checkSpec({ table: 'delivery_assignments', action: 'select', filters: [['eq', 'claim_token_hash', 'x']] }).ok, false);
  assert.equal(checkSpec({ table: 'delivery_assignments', action: 'insert', values: { slot_key: 'a', claim_token_hash: 'x' } }).ok, false);
  assert.equal(checkSpec({ table: 'kitchen_days', action: 'upsert', values: { delivery_date: '2026-01-01' }, onConflict: 'printed_at' }).ok, false);
  assert.equal(ok({ table: 'kitchen_days', action: 'upsert', values: { delivery_date: '2026-01-01' } }).onConflict, 'delivery_date');
  assert.equal(ok({ table: 'families', action: 'select', limit: 10 }).limit, 10);
});

test('memory database behaves like PostgREST for the queries the pages use', async () => {
  const db = createMemoryData({ seed: fakeSeed(new Date(2026, 11, 9)) });
  const run = s => db.run(ok(s));
  const active = await run({ table: 'families', action: 'select', filters: [['eq', 'active', true]], order: [['family_id', false]] });
  assert.equal(active.data.length, 23);
  assert.equal(active.data[0].family_id, 422);
  const one = await run({ table: 'families', action: 'select', columns: 'family_id,address', filters: [['eq', 'family_id', 405]], single: 'one' });
  assert.deepEqual(Object.keys(one.data), ['family_id', 'address']);
  const none = await run({ table: 'families', action: 'select', filters: [['eq', 'family_id', 1]], single: 'maybe' });
  assert.equal(none.data, null);
  assert.equal(none.error, null);
  const head = await run({ table: 'families', action: 'select', count: true, head: true, filters: [['in', 'family_id', [400, 401, 999]]] });
  assert.equal(head.count, 2);
  assert.equal(head.data, null);
  const dup = await run({ table: 'families', action: 'insert', values: { family_id: 400, address: 'x' } });
  assert.equal(dup.error.code, '23505');
  const added = await run({ table: 'families', action: 'insert', values: { family_id: 900, address: '9 Test St' }, returning: true, single: 'one' });
  assert.equal(added.data.family_id, 900);
  assert.ok(added.data.id > 24);
  await run({ table: 'kitchen_days', action: 'upsert', values: { delivery_date: '2026-12-09', printed_labels: 3 } });
  await run({ table: 'kitchen_days', action: 'upsert', values: { delivery_date: '2026-12-09', printed_labels: 5 } });
  const kd = await run({ table: 'kitchen_days', action: 'select' });
  assert.deepEqual(kd.data.map(r => r.printed_labels), [5]);
  const upd = await run({ table: 'families', action: 'update', values: { notes: 'changed' }, filters: [['eq', 'family_id', 900]], returning: true });
  assert.equal(upd.data[0].notes, 'changed');
  await run({ table: 'families', action: 'delete', filters: [['eq', 'family_id', 900]] });
  assert.equal((await run({ table: 'families', action: 'select', filters: [['eq', 'family_id', 900]] })).data.length, 0);
  // '*' never includes server-only columns.
  db.tables.delivery_assignments.push({ id: 1, slot_key: 'k', claim_token_hash: 'secret' });
  const a = await run({ table: 'delivery_assignments', action: 'select' });
  assert.ok(!('claim_token_hash' in a.data[0]));
});

test('browser client builds the same request as the supabase-js calls it replaces', async () => {
  const sent = [];
  globalThis.fetch = async (url, opts) => {
    sent.push({ url, body: JSON.parse(opts.body) });
    return { status: 200, json: async () => ({ data: [], error: null, count: null }) };
  };
  await organizerDb.from('families').select('*').eq('active', true).order('family_id', { ascending: true });
  await organizerDb.from('volunteer_weeks').insert({ slug: 's' }).select().single();
  await organizerDb.from('kitchen_days').upsert({ delivery_date: '2026-12-09' }, { onConflict: 'delivery_date' });
  await organizerDb.from('volunteer_week_signups').select('id', { count: 'exact', head: true }).eq('day_id', 3).is('cancelled_at', null);
  assert.equal(sent[0].url, '/api/data');
  assert.deepEqual(sent[0].body.filters, [['eq', 'active', true]]);
  assert.deepEqual(sent[0].body.order, [['family_id', true]]);
  assert.equal(sent[1].body.action, 'insert');
  assert.equal(sent[1].body.returning, true);
  assert.equal(sent[1].body.single, 'one');
  assert.equal(sent[2].body.onConflict, 'delivery_date');
  assert.equal(sent[3].body.count, true);
  assert.equal(sent[3].body.head, true);
  for (const s of sent) assert.ok(checkSpec(s.body).ok, JSON.stringify(s.body));
  globalThis.fetch = async () => ({ status: 401, json: async () => ({ error: 'unauthorized', message: 'Please log in again.' }) });
  const denied = await organizerDb.from('families').select('*');
  assert.equal(denied.error.code, 'unauthorized');
});

test('server code can use the claim-code column; browser requests cannot', async () => {
  const { serverDb } = await import('./serverClient.js');
  const mem = createMemoryData({ seed: fakeSeed(new Date(2026, 11, 9)) });
  const db = serverDb(mem);
  const ins = await db.from('delivery_assignments').insert({ slot_key: '2026-12-09-400', claim_token_hash: 'h1' }).select().single();
  assert.equal(ins.error, null);
  assert.equal(ins.data.claim_token_hash, 'h1');
  const found = await db.from('delivery_assignments').select('id').eq('claim_token_hash', 'h1');
  assert.equal(found.data.length, 1);
  assert.equal(checkSpec({ table: 'delivery_assignments', action: 'select', columns: 'claim_token_hash' }).ok, false);
});

test('browser requests cannot sort by the hidden column; upsert can ignore duplicates', async () => {
  assert.equal(checkSpec({ table: 'delivery_assignments', action: 'select', columns: 'id', order: [['claim_token_hash', true]] }).ok, false);
  const db = createMemoryData({ seed: { kitchen_days: [{ delivery_date: '2026-12-09', printed_labels: 4 }] } });
  const spec = checkSpec({ table: 'kitchen_days', action: 'upsert', values: { delivery_date: '2026-12-09', printed_labels: null }, onConflict: 'delivery_date', ignoreDuplicates: true });
  await db.run(spec.spec);
  assert.equal(db.tables.kitchen_days[0].printed_labels, 4);
});
