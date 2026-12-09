// Key for the volunteer page's opaque slot ids (see slots.js). Derived from
// the admin session secret, so there is nothing new to set up on the server.
// Server only.

import { hkdfSync } from 'node:crypto';

// Local fake mode (DATA_FAKE=1) without a secret: a fixed key, so made-up
// data works out of the box. Never used with the real database.
const DEV_SECRET = 'kok-dev-only-volunteer-slots';

const derive = secret => Buffer.from(hkdfSync('sha256', secret, '', 'kok-volunteer-slots', 32));

// 32-byte key, or null when the server has no secret (routes answer 503).
export function slotSecret(env = process.env) {
  if (env.ADMIN_SESSION_SECRET) return derive(env.ADMIN_SESSION_SECRET);
  if (env.DATA_FAKE === '1') return derive(DEV_SECRET);
  return null;
}
