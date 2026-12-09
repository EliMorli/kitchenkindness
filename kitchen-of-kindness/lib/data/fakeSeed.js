// Made-up data for local fake mode (DATA_FAKE=1) and tests. Every address,
// phone and name here is invented (555-01xx numbers, "Example"/"Test" streets).

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'];
const STREETS = ['Example Ave', 'Sample St', 'Testing Blvd', 'Placeholder Way', 'Demo Dr', 'Mockingbird Ln'];
const TOWNS = ['Testville, CA 90000', 'Sampleton, CA 90001', 'Demo Hills, CA 90002'];

export function fakeSeed(today = new Date()) {
  const families = [];
  for (let i = 0; i < 24; i++) {
    const days = i % 4 === 0 ? [...DAYS] : DAYS.filter((_, d) => (d + i) % 2 === 0);
    families.push({
      id: i + 1,
      family_id: 400 + i,
      address: `${100 + i * 7} ${STREETS[i % STREETS.length]}, ${TOWNS[i % TOWNS.length]}`,
      unit: i % 5 === 0 ? String(i + 1) : null,
      instructions: i % 3 === 0 ? 'Ring doorbell' : 'Leave at door',
      contact: `(555) 010-${String(i).padStart(2, '0')}00`.slice(0, 14),
      delivery_days: days,
      active: i !== 23,
      notes: i % 6 === 0 ? 'Test note: no nuts' : '',
      people_count: 1 + (i % 5),
      saturday_meals: i % 7 === 0,
      latitude: 34.15 + (i % 6) * 0.01,
      longitude: -118.45 + Math.floor(i / 6) * 0.01,
      created_at: '2026-01-20T10:00:00.000Z'
    });
  }
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const weekDays = [];
  for (let d = new Date(start), n = 0; d <= end; d.setDate(d.getDate() + 1), n++) {
    weekDays.push({ id: n + 1, week_id: 1, date: ymd(d), capacity: 3, note: '', time_label: '9am–12pm' });
  }
  return {
    families,
    delivery_assignments: [],
    family_pauses: [],
    kitchen_days: [],
    volunteer_weeks: [
      { id: 1, slug: 'test-week', title: 'Test Week', subtitle: 'Made-up special week', emoji: '🧪', start_date: ymd(start), end_date: ymd(end), active: true, created_at: '2026-01-20T10:00:00.000Z' }
    ],
    volunteer_week_days: weekDays,
    volunteer_week_signups: [],
    volunteer_week_orders: [
      { id: 1, week_id: 1, family_id: null, label: 'Test order', address: '1 Fake Plaza, Testville, CA 90000', unit: null, contact: '(555) 010-9900', instructions: 'Leave at door', notes: '', people_count: 2, delivery_date: null, sort_order: 0, created_at: '2026-01-20T10:00:00.000Z' }
    ]
  };
}
