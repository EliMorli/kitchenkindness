// Mark your own claimed delivery as delivered: POST { date, slot, token } ->
// { ok }. See lib/volunteer/api.js.

import { markDelivered } from '../../../../lib/volunteer/api';
import { volunteerPost } from '../../../../lib/volunteer/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = volunteerPost(markDelivered);
