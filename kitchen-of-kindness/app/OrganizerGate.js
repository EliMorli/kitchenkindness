'use client';

// Shows its children only after the organizer (admin) login is checked on
// the server; otherwise a password form. Children mount after login, so
// their data loading starts only then.

import { useState } from 'react';
import { useOrganizerSession } from '../lib/organizerSession';
import Wordmark from './Wordmark';

export default function OrganizerGate({ title = 'Sign in', children }) {
  const { status, login, retry } = useOrganizerSession();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (status === 'ready') return children;
  if (status === 'checking') {
    return (
      <div className="password-screen">
        <div className="password-card"><p>Loading…</p></div>
      </div>
    );
  }
  return (
    <div className="password-screen">
      <div className="password-card">
        <Wordmark />
        <h1>{title}</h1>
        {status === 'error' ? (
          <>
            <p>Couldn’t reach the server. Check the internet connection.</p>
            <button type="button" onClick={retry}>Try again</button>
          </>
        ) : status === 'not_configured' ? (
          <p>The admin login isn’t set up on the server yet.</p>
        ) : (
          <>
            <p>Enter the admin password to continue</p>
            <form
              onSubmit={async e => {
                e.preventDefault();
                setBusy(true);
                const r = await login(password);
                setBusy(false);
                if (r.ok) {
                  setPassword('');
                  setError('');
                } else setError(r.error);
              }}
            >
              <input type="password" placeholder="Admin password" value={password} onChange={e => setPassword(e.target.value)} autoFocus />
              <button type="submit" disabled={busy}>{busy ? 'Checking…' : 'Enter'}</button>
            </form>
            {error && <p className="password-error">{error}</p>}
          </>
        )}
      </div>
    </div>
  );
}
