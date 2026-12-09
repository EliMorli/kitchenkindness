'use client';

// The organizer (admin) login for pages that show private details: checked
// on the server (/api/admin/session cookie). A data request that comes back
// "log in again" (see lib/data/client.js) shows the login form.

import { useCallback, useEffect, useState } from 'react';
import { loginAdmin, serverSession } from './adminLogin';
import { UNAUTHORIZED_EVENT } from './data/client';

// status: checking | ready | login | not_configured | error
export function useOrganizerSession() {
  const [status, setStatus] = useState('checking');
  const check = useCallback(async () => {
    setStatus('checking');
    const s = await serverSession();
    setStatus(s.error ? 'error' : !s.configured ? 'not_configured' : s.authenticated ? 'ready' : 'login');
  }, []);
  useEffect(() => {
    check();
    const onUnauthorized = () => setStatus('login');
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [check]);
  const login = useCallback(async password => {
    const r = await loginAdmin(password);
    if (r.ok) setStatus('ready');
    return r;
  }, []);
  return { status, login, retry: check };
}
