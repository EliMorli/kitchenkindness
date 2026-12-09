// A database request from an organizer page, as plain data:
//   { table, action: 'select'|'insert'|'update'|'upsert'|'delete',
//     columns: '*' | 'a,b',           // what to return (select, or after a write)
//     returning: bool,                 // writes: return the written rows
//     filters: [[op, column, value]],  // op: eq neq is in gt gte lt lte
//     order: [[column, ascending]], limit, single: 'one'|'maybe'|null,
//     count: bool, head: bool, values, onConflict, ignoreDuplicates }
// checkSpec validates one against the table allowlist so the server only
// runs simple, known queries. Pure, for tests and both sides.

import { SERVER_ONLY_COLUMNS, TABLES } from './schema.js';

const ACTIONS = ['select', 'insert', 'update', 'upsert', 'delete'];
const OPS = ['eq', 'neq', 'is', 'in', 'gt', 'gte', 'lt', 'lte'];
const MAX_LIMIT = 5000;
const MAX_ROWS_WRITE = 500;

const isScalar = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isValue = v => isScalar(v) || (Array.isArray(v) && v.length <= 1000 && v.every(isScalar));

function parseColumns(columns, table, hidden) {
  if (columns == null || columns === '' || columns === '*') return '*';
  if (typeof columns !== 'string') return null;
  const list = columns.split(',').map(c => c.trim()).filter(Boolean);
  if (!list.length || list.some(c => !TABLES[table].columns.includes(c) || hidden.includes(c))) return null;
  return list.join(',');
}

function checkRow(row, table, hidden) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return 'Each row must be an object.';
  for (const [k, v] of Object.entries(row)) {
    if (!TABLES[table].columns.includes(k) || hidden.includes(k)) return `Unknown column ${k}.`;
    if (!isValue(v)) return `Bad value for ${k}.`;
  }
  return '';
}

// -> { ok: true, spec } (normalized) or { ok: false, error }
// serverOnly: true lets server code (never a browser request) use the
// server-only columns.
export function checkSpec(input, { serverOnly = false } = {}) {
  const s = input || {};
  const hidden = serverOnly ? [] : SERVER_ONLY_COLUMNS;
  const fail = error => ({ ok: false, error });
  if (!Object.prototype.hasOwnProperty.call(TABLES, s.table)) return fail('Unknown table.');
  if (!ACTIONS.includes(s.action)) return fail('Unknown action.');
  const t = TABLES[s.table];
  const columns = parseColumns(s.columns, s.table, hidden);
  if (!columns) return fail('Unknown column.');

  const filters = [];
  for (const f of s.filters || []) {
    if (!Array.isArray(f) || f.length !== 3) return fail('Bad filter.');
    const [op, col, value] = f;
    if (!OPS.includes(op) || !t.columns.includes(col) || hidden.includes(col)) return fail('Bad filter.');
    if (op === 'in' ? !Array.isArray(value) || !isValue(value) : !isScalar(value)) return fail('Bad filter value.');
    if (op === 'is' && value !== null && typeof value !== 'boolean') return fail('Bad filter value.');
    filters.push([op, col, value]);
  }
  const order = [];
  for (const o of s.order || []) {
    if (!Array.isArray(o) || !t.columns.includes(o[0]) || hidden.includes(o[0])) return fail('Bad order.');
    order.push([o[0], o[1] !== false]);
  }
  let limit = null;
  if (s.limit != null) {
    limit = Number(s.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return fail('Bad limit.');
  }
  const single = s.single === 'one' || s.single === 'maybe' ? s.single : null;

  let values = null;
  if (['insert', 'update', 'upsert'].includes(s.action)) {
    const rows = Array.isArray(s.values) ? s.values : [s.values];
    if (s.action === 'update' && Array.isArray(s.values)) return fail('Update takes one object.');
    if (!rows.length || rows.length > MAX_ROWS_WRITE) return fail('Bad values.');
    for (const r of rows) {
      const err = checkRow(r, s.table, hidden);
      if (err) return fail(err);
    }
    values = s.values;
  }
  // Writes that change existing rows must say which ones.
  if ((s.action === 'update' || s.action === 'delete') && !filters.length) return fail('Update and delete need a filter.');
  let onConflict = null;
  if (s.action === 'upsert') {
    onConflict = s.onConflict || t.unique[t.unique.length - 1].join(',');
    const cols = onConflict.split(',');
    if (!t.unique.some(u => u.join(',') === cols.join(','))) return fail('Bad conflict target.');
  }
  return {
    ok: true,
    spec: {
      table: s.table, action: s.action, columns, returning: s.action === 'select' || !!s.returning, filters, order, limit,
      single, count: !!s.count, head: !!s.head, values, onConflict, ignoreDuplicates: s.action === 'upsert' && !!s.ignoreDuplicates,
      serverOnly
    }
  };
}
