// Claim an open slot: POST { date, slot, name, phone } -> { ok, token }.
// The name and phone stay on the server; the token lets this volunteer
// cancel or mark the delivery later. See lib/volunteer/api.js.

import { claim } from '../../../../lib/volunteer/api';
import { volunteerPost } from '../../../../lib/volunteer/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = volunteerPost(claim);
