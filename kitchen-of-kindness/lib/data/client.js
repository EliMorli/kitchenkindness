// Browser side of /api/data: the same small query API the organizer pages
// used with Supabase (from/select/insert/update/upsert/delete, eq/is/in/...,
// order/limit/single), but every query runs on the server after the admin
// login is checked. Results look like supabase-js: { data, error, count }.
// There is no realtime: pages poll.

export const UNAUTHORIZED_EVENT = 'kok:unauthorized';

async function run(spec) {
  let res;
  try {
    res = await fetch('/api/data', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(spec)
    });
  } catch {
    return { data: null, error: { message: 'No connection. Check the internet and try again.', code: 'network' }, count: null };
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 401 || (res.status === 503 && body?.error === 'not_configured')) {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    return { data: null, error: { message: body?.message || 'Please log in again.', code: 'unauthorized' }, count: null };
  }
  if (body && 'data' in body) return body;
  return { data: null, error: { message: body?.message || `Request failed (${res.status})`, code: body?.error || String(res.status) }, count: null };
}

class Query {
  constructor(table) {
    this.spec = { table, action: null, columns: '*', returning: false, filters: [], order: [], limit: null, single: null };
  }
  select(columns = '*', opts = {}) {
    if (this.spec.action) {
      this.spec.returning = true;
      this.spec.columns = columns;
    } else {
      Object.assign(this.spec, { action: 'select', columns, count: opts.count === 'exact', head: !!opts.head });
    }
    return this;
  }
  insert(values) {
    Object.assign(this.spec, { action: 'insert', values });
    return this;
  }
  update(values) {
    Object.assign(this.spec, { action: 'update', values });
    return this;
  }
  upsert(values, opts = {}) {
    Object.assign(this.spec, { action: 'upsert', values, onConflict: opts.onConflict || null, ignoreDuplicates: !!opts.ignoreDuplicates });
    return this;
  }
  delete() {
    this.spec.action = 'delete';
    return this;
  }
  filter(op, col, value) {
    this.spec.filters.push([op, col, value]);
    return this;
  }
  eq(c, v) { return this.filter('eq', c, v); }
  neq(c, v) { return this.filter('neq', c, v); }
  is(c, v) { return this.filter('is', c, v); }
  in(c, v) { return this.filter('in', c, v); }
  gt(c, v) { return this.filter('gt', c, v); }
  gte(c, v) { return this.filter('gte', c, v); }
  lt(c, v) { return this.filter('lt', c, v); }
  lte(c, v) { return this.filter('lte', c, v); }
  order(col, opts = {}) {
    this.spec.order.push([col, opts.ascending !== false]);
    return this;
  }
  limit(n) {
    this.spec.limit = n;
    return this;
  }
  single() {
    this.spec.single = 'one';
    return this;
  }
  maybeSingle() {
    this.spec.single = 'maybe';
    return this;
  }
  then(resolve, reject) {
    return run(this.spec).then(resolve, reject);
  }
}

export const organizerDb = { from: table => new Query(table) };
