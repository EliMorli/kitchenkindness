// The app's own tables (not mail), their columns and unique keys. Organizer
// pages reach them only through /api/data (admin login checked on the
// server); the public site key has no access to them.

export const TABLES = {
  families: {
    columns: [
      'id', 'family_id', 'address', 'instructions', 'contact', 'delivery_days', 'active', 'notes', 'created_at',
      'people_count', 'saturday_meals', 'latitude', 'longitude', 'unit'
    ],
    unique: [['id'], ['family_id']],
    autoId: true
  },
  delivery_assignments: {
    columns: [
      'id', 'slot_key', 'delivery_date', 'family_id', 'volunteer_name', 'created_at', 'volunteer_phone', 'delivered_at',
      'cancelled_at', 'claim_token_hash'
    ],
    unique: [['id'], ['slot_key']],
    autoId: true
  },
  family_pauses: {
    columns: ['id', 'family_id', 'kind', 'day_name', 'start_date', 'end_date', 'reason', 'created_at'],
    unique: [['id']],
    autoId: true
  },
  kitchen_days: {
    columns: ['delivery_date', 'printed_at', 'printed_labels', 'copied_at', 'delivered_at', 'updated_at'],
    unique: [['delivery_date']],
    autoId: false
  },
  volunteer_weeks: {
    columns: ['id', 'slug', 'title', 'subtitle', 'emoji', 'start_date', 'end_date', 'active', 'created_at'],
    unique: [['id'], ['slug']],
    autoId: true
  },
  volunteer_week_days: {
    columns: ['id', 'week_id', 'date', 'capacity', 'note', 'time_label'],
    unique: [['id'], ['date', 'week_id']],
    autoId: true
  },
  volunteer_week_signups: {
    columns: ['id', 'day_id', 'volunteer_name', 'volunteer_phone', 'created_at', 'cancelled_at', 'claim_token_hash'],
    unique: [['id']],
    autoId: true
  },
  volunteer_week_orders: {
    columns: [
      'id', 'week_id', 'family_id', 'label', 'address', 'unit', 'contact', 'instructions', 'notes', 'people_count',
      'delivery_date', 'sort_order', 'created_at'
    ],
    unique: [['id']],
    autoId: true
  }
};

// Columns never sent to a browser, not even an organizer's.
export const SERVER_ONLY_COLUMNS = ['claim_token_hash'];
