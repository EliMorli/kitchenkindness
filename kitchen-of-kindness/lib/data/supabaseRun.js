// Runs a checked spec (see spec.js) against Supabase with the server's
// service-role client. Server only.

import { SERVER_ONLY_COLUMNS, TABLES } from './schema.js';

// '*' becomes the known columns minus server-only ones, so a browser never
// receives those even from an organizer query.
const columnList = (table, columns, serverOnly) =>
  columns === '*' ? TABLES[table].columns.filter(c => serverOnly || !SERVER_ONLY_COLUMNS.includes(c)).join(',') : columns;

export function createSupabaseRunner(client) {
  return {
    async run(spec) {
      const cols = columnList(spec.table, spec.columns, spec.serverOnly);
      let q = client.from(spec.table);
      if (spec.action === 'select') q = q.select(cols, { count: spec.count ? 'exact' : undefined, head: spec.head });
      else if (spec.action === 'insert') q = q.insert(spec.values);
      else if (spec.action === 'update') q = q.update(spec.values);
      else if (spec.action === 'upsert') q = q.upsert(spec.values, { onConflict: spec.onConflict, ignoreDuplicates: spec.ignoreDuplicates });
      else if (spec.action === 'delete') q = q.delete();
      for (const [op, col, value] of spec.filters) q = q[op](col, value);
      if (spec.action !== 'select' && spec.returning) q = q.select(cols);
      for (const [col, ascending] of spec.order) q = q.order(col, { ascending });
      if (spec.limit) q = q.limit(spec.limit);
      if (spec.single === 'one') q = q.single();
      else if (spec.single === 'maybe') q = q.maybeSingle();
      const { data, error, count } = await q;
      return {
        data: data ?? null,
        error: error ? { message: error.message, code: error.code || '' } : null,
        count: count ?? null
      };
    }
  };
}
