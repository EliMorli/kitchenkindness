// In-memory stand-in for the app's tables, for tests and local fake mode
// (DATA_FAKE=1). Runs a checked spec (see spec.js) the way PostgREST would.

import { SERVER_ONLY_COLUMNS, TABLES } from './schema.js';

const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function matches(row, filters) {
  return filters.every(([op, col, value]) => {
    const v = row[col];
    switch (op) {
      case 'eq': return v === value || (v != null && value != null && String(v) === String(value));
      case 'neq': return !(v === value || (v != null && value != null && String(v) === String(value)));
      case 'is': return value === null ? v == null : v === value;
      case 'in': return value.some(x => x === v || String(x) === String(v));
      case 'gt': return v != null && v > value;
      case 'gte': return v != null && v >= value;
      case 'lt': return v != null && v < value;
      case 'lte': return v != null && v <= value;
      default: return false;
    }
  });
}

function compare(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // nulls last, like Postgres ascending
  if (b == null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function createMemoryData({ seed = {}, now = () => new Date() } = {}) {
  const tables = Object.fromEntries(Object.keys(TABLES).map(t => [t, clone(seed[t] || [])]));
  const seq = Object.fromEntries(
    Object.keys(TABLES).map(t => [t, Math.max(0, ...tables[t].map(r => Number(r.id) || 0))])
  );

  const pick = (row, columns, table, serverOnly) => {
    const out = {};
    const cols = columns === '*' ? TABLES[table].columns : columns.split(',');
    for (const c of cols) if (serverOnly || !SERVER_ONLY_COLUMNS.includes(c)) out[c] = row[c] ?? null;
    return out;
  };
  const conflictWith = (table, row, ignore) =>
    TABLES[table].unique.find(cols =>
      tables[table].some(r => r !== ignore && cols.every(c => row[c] != null && String(r[c]) === String(row[c])))
    );
  const fail = (message, code) => ({ data: null, error: { message, code }, count: null });

  function finish(spec, rows, count) {
    let out = rows;
    for (const [col, asc] of [...spec.order].reverse()) {
      out = [...out].sort((a, b) => compare(a[col], b[col]) * (asc ? 1 : -1));
    }
    if (spec.limit) out = out.slice(0, spec.limit);
    if (!spec.returning) return { data: null, error: null, count };
    const data = out.map(r => pick(r, spec.columns, spec.table, spec.serverOnly));
    if (spec.single) {
      if (data.length > 1) return fail('JSON object requested, multiple (or no) rows returned', 'PGRST116');
      if (!data.length) return spec.single === 'maybe' ? { data: null, error: null, count } : fail('JSON object requested, multiple (or no) rows returned', 'PGRST116');
      return { data: data[0], error: null, count };
    }
    return { data: spec.head ? null : data, error: null, count };
  }

  function insertRow(table, values) {
    const row = clone(values);
    if (TABLES[table].autoId && row.id == null) row.id = ++seq[table];
    if (TABLES[table].columns.includes('created_at') && row.created_at == null) row.created_at = now().toISOString();
    return row;
  }

  return {
    tables,
    async run(spec) {
      const t = tables[spec.table];
      if (spec.action === 'select') {
        const rows = t.filter(r => matches(r, spec.filters));
        return finish(spec, rows, spec.count ? rows.length : null);
      }
      if (spec.action === 'insert' || spec.action === 'upsert') {
        const list = Array.isArray(spec.values) ? spec.values : [spec.values];
        const written = [];
        for (const values of list) {
          if (spec.action === 'upsert') {
            const cols = spec.onConflict.split(',');
            const existing = t.find(r => cols.every(c => values[c] != null && String(r[c]) === String(values[c])));
            if (existing) {
              if (spec.ignoreDuplicates) continue;
              Object.assign(existing, clone(values));
              written.push(existing);
              continue;
            }
          }
          const row = insertRow(spec.table, values);
          if (conflictWith(spec.table, row)) return fail(`duplicate key value violates unique constraint`, '23505');
          t.push(row);
          written.push(row);
        }
        return finish(spec, written, null);
      }
      if (spec.action === 'update') {
        const rows = t.filter(r => matches(r, spec.filters));
        for (const r of rows) {
          const next = { ...r, ...clone(spec.values) };
          if (conflictWith(spec.table, next, r)) return fail('duplicate key value violates unique constraint', '23505');
        }
        rows.forEach(r => Object.assign(r, clone(spec.values)));
        return finish(spec, rows, null);
      }
      if (spec.action === 'delete') {
        const gone = t.filter(r => matches(r, spec.filters));
        tables[spec.table] = t.filter(r => !gone.includes(r));
        return finish(spec, gone, null);
      }
      return fail('Unknown action');
    }
  };
}
