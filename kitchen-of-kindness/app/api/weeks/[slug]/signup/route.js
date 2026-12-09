// Sign up for a day: POST { dayId, name, phone } -> { ok, token, signupId }.
// Keep the token: it is the only way to cancel. See lib/volunteer/weeks.js.

import { signup } from '../../../../../lib/volunteer/weeks';
import { weekPost } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = weekPost(signup);
