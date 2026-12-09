// Public special-week sheet: GET -> { week: { slug, title, subtitle, emoji,
// start_date, end_date, active }, days: [{ id, date, capacity, time_label,
// note, taken }], today }. Counts only: no names or phones.
// See lib/volunteer/weeks.js.

import { publicWeek } from '../../../../lib/volunteer/weeks';
import { weekGet } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = weekGet(publicWeek);
