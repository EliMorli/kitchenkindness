// Shared plumbing for the /api/volunteer routes: the database and slot key,
// JSON in and out (never cached), and friendly errors. Server only.

import { jsonError, sameOrigin } from '../adminSession.js';
import { serverDb } from '../data/serverClient.js';
import { slotSecret } from './secret.js';

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

async function respond(action, input) {
  const db = serverDb();
  const key = slotSecret();
  if (!db || !key) return jsonError(503, 'not_configured', 'The sign-up sheet is not available right now. Please try again later.');
  try {
    const { status, body } = await action({ db, key, now: new Date() }, input);
    return new Response(JSON.stringify(body), { status, headers });
  } catch (err) {
    console.error('volunteer request failed:', err?.code || err?.name || 'error');
    return jsonError(500, 'server_error', 'Something went wrong. Please try again.');
  }
}

// GET handler: the query string is the input.
export const volunteerGet = action => request =>
  respond(action, Object.fromEntries(new URL(request.url).searchParams));

// POST handler: a JSON object body is the input. Only from this site.
export const volunteerPost = action => async request => {
  if (!sameOrigin(request)) return jsonError(403, 'forbidden', 'Request not allowed.');
  let input = null;
  try {
    input = await request.json();
  } catch {
    // handled below
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return jsonError(400, 'bad_json', 'Bad request.');
  return respond(action, input);
};
