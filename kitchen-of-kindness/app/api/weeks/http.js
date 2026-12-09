// Shared plumbing for the /api/weeks routes (the public special-week sign-up
// page): the database, JSON in and out (never cached), and friendly errors.
// Not a route itself. Server only. See lib/volunteer/weeks.js.

import { jsonError, sameOrigin } from '../../../lib/adminSession';
import { serverDb } from '../../../lib/data/serverClient';

const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });

async function respond(action) {
  const db = serverDb();
  if (!db) return jsonError(503, 'not_configured', 'Sign-ups are not available right now. Please try again later.');
  try {
    const { status, body } = await action({ db, now: new Date() });
    return json(body, status);
  } catch (err) {
    console.error('week request failed:', err?.code || err?.name || 'error');
    return jsonError(500, 'server_error', 'Something went wrong. Please try again.');
  }
}

// GET handler for /api/weeks/[slug]: `load(ctx, slug)` returns the data, or
// null for 404.
export const weekGet = load => async (request, { params }) => {
  const { slug } = await params;
  return respond(async ctx => {
    const data = await load(ctx, slug);
    return data
      ? { status: 200, body: data }
      : { status: 404, body: { error: 'not_found', message: "This sign-up week doesn't exist." } };
  });
};

// POST handler: a JSON object body plus the slug from the URL is the input.
// Only from this site.
export const weekPost = action => async (request, { params }) => {
  if (!sameOrigin(request)) return jsonError(403, 'forbidden', 'Request not allowed.');
  let input = null;
  try {
    input = await request.json();
  } catch {
    // handled below
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return jsonError(400, 'bad_json', 'Bad request.');
  const { slug } = await params;
  return respond(ctx => action(ctx, { ...input, slug }));
};
