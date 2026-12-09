// Organizer database access: the admin, kitchen, labels and Kitchen Live
// pages send simple queries here (see lib/data/client.js). The admin login is
// checked on the server, and only known tables and columns are allowed.

import { requireAdmin, jsonError } from '../../../lib/adminSession';
import { checkSpec } from '../../../lib/data/spec';
import { getDataRunner } from '../../../lib/data/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function POST(request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'bad_json', 'Bad request.');
  }
  const checked = checkSpec(body);
  if (!checked.ok) return json({ data: null, error: { message: checked.error, code: 'bad_request' }, count: null }, 400);
  const runner = getDataRunner();
  if (!runner) return jsonError(503, 'no_db', 'The server database key is not set.');
  try {
    return json(await runner.run(checked.spec));
  } catch (err) {
    console.error('data request failed:', err?.code || err?.name || 'error');
    return json({ data: null, error: { message: 'Database error. Try again.', code: 'server_error' }, count: null }, 500);
  }
}
