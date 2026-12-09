// Public volunteer sign-up sheet: GET ?from=YYYY-MM-DD&to=YYYY-MM-DD ->
// { days: [{ date, slots: [{ id, group, area, taken, delivered }], totals }],
//   volunteers }. No addresses, phones, family numbers or names.
// See lib/volunteer/api.js.

import { listDays } from '../../../lib/volunteer/api';
import { volunteerGet } from '../../../lib/volunteer/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = volunteerGet(listDays);
