// Where the server reads and writes the app's tables: the real database with
// the service-role key, or (DATA_FAKE=1) an in-memory copy with made-up data.
// Server only.

import { getSupabaseAdmin } from '../supabaseAdmin.js';
import { createMemoryData } from './memoryDb.js';
import { fakeSeed } from './fakeSeed.js';
import { createSupabaseRunner } from './supabaseRun.js';

export const dataFake = () => process.env.DATA_FAKE === '1';

export function getDataRunner() {
  if (dataFake()) {
    globalThis.__kokFakeData ??= createMemoryData({ seed: fakeSeed() });
    return globalThis.__kokFakeData;
  }
  const admin = getSupabaseAdmin();
  return admin ? createSupabaseRunner(admin) : null;
}
