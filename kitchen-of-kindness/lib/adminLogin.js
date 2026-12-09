// Browser side of the admin login: the password is checked on the server
// (/api/admin/session), which sets the httpOnly session cookie every
// organizer page and route checks.

import { UNAUTHORIZED_EVENT } from './data/client';

// The old browser-only flag; nothing reads it now. Cleared on login.
const OLD_FLAG = 'kok_admin_authenticated';
function clearOldFlag() {
  try {
    localStorage.removeItem(OLD_FLAG);
  } catch {
    // ignore
  }
}

// Returns { ok: true } or { ok: false, error }.
export async function loginAdmin(password) {
  let res;
  try {
    res = await fetch('/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ password })
    });
  } catch {
    return { ok: false, error: 'No connection. Check the internet and try again.' };
  }
  if (res.ok) {
    clearOldFlag();
    return { ok: true };
  }
  if (res.status === 503) {
    const body = await res.json().catch(() => ({}));
    return {
      ok: false,
      error: body.message || "Admin login isn't set up on the server yet (ADMIN_PASSWORD and ADMIN_SESSION_SECRET in Vercel)."
    };
  }
  if (res.status === 401) return { ok: false, error: 'Incorrect admin password.' };
  return { ok: false, error: 'Could not check the password. Try again.' };
}

// { configured, authenticated } from the server, or { error: true } when the
// server couldn't be reached (offline, a failed request).
export async function serverSession() {
  try {
    const res = await fetch('/api/admin/session', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return { error: true, status: res.status, configured: false, authenticated: false };
    return await res.json();
  } catch {
    return { error: true, offline: true, configured: false, authenticated: false };
  }
}

// Logs this browser out; every organizer screen on the page goes back to
// its login form (they listen for UNAUTHORIZED_EVENT).
export async function logoutAdminServer() {
  try {
    await fetch('/api/admin/session', { method: 'DELETE', credentials: 'same-origin' });
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
}
