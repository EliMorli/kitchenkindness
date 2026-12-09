// Cancel your own sign-up: POST { signupId, token } -> { ok }.
// See lib/volunteer/weeks.js.

import { cancel } from '../../../../../lib/volunteer/weeks';
import { weekPost } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = weekPost(cancel);
