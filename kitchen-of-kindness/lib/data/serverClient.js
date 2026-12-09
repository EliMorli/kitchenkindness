// Server-side query client with the same API as lib/data/client.js, running
// straight against getDataRunner(). For server routes only: it can use the
// server-only columns (claim codes), which a browser request never can.
// Returns null when no database is configured.

import { checkSpec } from './spec.js';
import { getDataRunner } from './server.js';

class ServerQuery {
  constructor(runner, table) {
    this.runner = runner;
    this.spec = { table, action: null, columns: '*', returning: false, filters: [], order: [], limit: null, single: null };
  }
  select(columns = '*', opts = {}) {
    if (this.spec.action) {
      this.spec.returning = true;
      this.spec.columns = columns;
    } else Object.assign(this.spec, { action: 'select', columns, count: opts.count === 'exact', head: !!opts.head });
    return this;
  }
  insert(values) { Object.assign(this.spec, { action: 'insert', values }); return this; }
  update(values) { Object.assign(this.spec, { action: 'update', values }); return this; }
  upsert(values, opts = {}) {
    Object.assign(this.spec, { action: 'upsert', values, onConflict: opts.onConflict || null, ignoreDuplicates: !!opts.ignoreDuplicates });
    return this;
  }
  delete() { this.spec.action = 'delete'; return this; }
  filter(op, c, v) { this.spec.filters.push([op, c, v]); return this; }
  eq(c, v) { return this.filter('eq', c, v); }
  neq(c, v) { return this.filter('neq', c, v); }
  is(c, v) { return this.filter('is', c, v); }
  in(c, v) { return this.filter('in', c, v); }
  gt(c, v) { return this.filter('gt', c, v); }
  gte(c, v) { return this.filter('gte', c, v); }
  lt(c, v) { return this.filter('lt', c, v); }
  lte(c, v) { return this.filter('lte', c, v); }
  order(col, opts = {}) { this.spec.order.push([col, opts.ascending !== false]); return this; }
  limit(n) { this.spec.limit = n; return this; }
  single() { this.spec.single = 'one'; return this; }
  maybeSingle() { this.spec.single = 'maybe'; return this; }
  then(resolve, reject) {
    const checked = checkSpec(this.spec, { serverOnly: true });
    const p = checked.ok
      ? this.runner.run(checked.spec)
      : Promise.resolve({ data: null, error: { message: checked.error, code: 'bad_request' }, count: null });
    return p.then(resolve, reject);
  }
}

export function serverDb(runner = getDataRunner()) {
  return runner ? { from: table => new ServerQuery(runner, table) } : null;
}
