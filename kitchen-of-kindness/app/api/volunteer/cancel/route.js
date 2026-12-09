// Cancel your own claim: POST { date, slot, token } -> { ok }.
// See lib/volunteer/api.js.

import { cancel } from '../../../../lib/volunteer/api';
import { volunteerPost } from '../../../../lib/volunteer/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = volunteerPost(cancel);
