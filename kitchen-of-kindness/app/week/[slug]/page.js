'use client';

// Public "special week" sign-up page. Everything comes from /api/weeks/[slug],
// which shows each day's capacity and how many spots are taken: never who
// took them (names and phones are for the coordinator only).
//
// Signing up returns a token, kept on this device in localStorage
// ('kok_week_signups'); a day is "yours" when you hold a token for it, and
// only the token can cancel it.

import { Clock } from 'lucide-react';
import { use, useEffect, useRef, useState } from 'react';
import { todayStr, dayName, shortDate, longDate } from '../../../lib/weeks';

const CONFETTI_COLORS = ['#f59e0b', '#ef4444', '#0891b2', '#8b5cf6', '#10b981', '#ec4899', '#fbbf24'];
const SIGNUPS_KEY = 'kok_week_signups';
const POLL_MS = 30 * 1000;

const firstName = full => String(full || '').trim().split(/\s+/)[0] || '';

// null when unlimited, otherwise remaining spots (never below 0).
const spotsLeft = day => (day.capacity == null ? null : Math.max(0, day.capacity - day.taken));
const isFull = day => day.capacity != null && day.taken >= day.capacity;

// Your sign-ups on this device: { [signupId]: { token, dayId } }.
function readSignups() {
  try {
    const v = JSON.parse(localStorage.getItem(SIGNUPS_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeSignups(signups) {
  try {
    localStorage.setItem(SIGNUPS_KEY, JSON.stringify(signups));
  } catch {
    // Private mode: the sign-up still counts, but can't be cancelled from here later.
  }
}

export default function WeekPage({ params }) {
  const { slug } = use(params);
  const [sheet, setSheet] = useState(null); // { week, days, today }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedDay, setSelectedDay] = useState(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [mySignups, setMySignups] = useState({});
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [confetti, setConfetti] = useState([]);
  const cardRefs = useRef({});
  const scrolledRef = useRef(false);
  const loadedRef = useRef(false);
  const week = sheet?.week;
  const days = sheet?.days || [];
  // The kitchen's date (Los Angeles) from the server, so "past" matches it.
  const today = sheet?.today || todayStr();

  // GET (no body) or POST to /api/weeks/[slug]...; always { status, ...json }.
  const api = async (path, body) => {
    const init = body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {};
    try {
      const res = await fetch(`/api/weeks/${encodeURIComponent(slug)}${path}`, { ...init, cache: 'no-store', credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      return { ...data, status: res.status };
    } catch {
      return { status: 0, error: 'network', message: 'No connection. Check the internet and try again.' };
    }
  };

  useEffect(() => {
    try {
      setName(localStorage.getItem('kok_volunteer_name') || '');
      setPhone(localStorage.getItem('kok_volunteer_phone') || '');
    } catch {}
    setMySignups(readSignups());
    // Another tab signed up or cancelled.
    const onStorage = e => { if (e.key === SIGNUPS_KEY) setMySignups(readSignups()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const refresh = async () => {
    const r = await api('');
    if (r.status === 200 && r.week) {
      loadedRef.current = true;
      setSheet({ week: r.week, days: r.days || [], today: r.today });
      setError(r.week.active ? '' : 'This sign-up week is closed.');
    } else if (r.status === 404) {
      setSheet(null);
      setError('This sign-up week doesn\'t exist.');
    } else {
      console.error('Error loading week:', r.error || r.status);
      // Keep showing the last good sheet if a background refresh fails.
      if (!loadedRef.current) setError(r.status === 503 ? 'Sign-ups are unavailable right now.' : 'Could not load this week. Please try again.');
    }
    setLoading(false);
  };

  useEffect(() => { refresh(); }, [slug]);

  // Other volunteers' sign-ups show up within 30 seconds while the tab is
  // open, and right away when coming back to it.
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [slug]);

  // Land on today's bubble (or the next upcoming day) the first time it renders.
  useEffect(() => {
    if (!week || scrolledRef.current) return;
    const target = days.find(d => d.date === today) || days.find(d => d.date > today);
    if (target && cardRefs.current[target.id]) {
      scrolledRef.current = true;
      setTimeout(() => {
        cardRefs.current[target.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 250);
    }
  }, [sheet]);

  const showToast = (text, kind = 'ok') => {
    setToast({ text, kind });
    setTimeout(() => setToast(null), 3200);
  };

  const burstConfetti = () => {
    const pieces = Array.from({ length: 28 }, (_, i) => ({
      id: `${Date.now()}-${i}`,
      left: Math.random() * 100,
      delay: Math.random() * 0.25,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      rotate: Math.random() * 360,
      size: 6 + Math.random() * 8
    }));
    setConfetti(pieces);
    setTimeout(() => setConfetti([]), 1800);
  };

  // Your sign-up for a day on this device: { signupId, token } or null.
  const mySignup = day => {
    const hit = Object.entries(mySignups).find(([, s]) => s && String(s.dayId) === String(day.id));
    return hit ? { signupId: hit[0], token: hit[1].token } : null;
  };

  const saveSignup = (signupId, value) => {
    const next = { ...readSignups() };
    if (value) next[signupId] = value;
    else delete next[signupId];
    writeSignups(next);
    setMySignups(next);
  };

  const openSignup = day => {
    if (day.date < today || isFull(day) || mySignup(day)) return;
    setSelectedDay(day);
  };

  const handleSignup = async () => {
    if (!selectedDay) return;
    const cleanName = name.trim();
    const cleanPhone = phone.trim();
    if (!cleanName || !cleanPhone) return;
    setSaving(true);
    const day = selectedDay;
    const r = await api('/signup', { dayId: day.id, name: cleanName, phone: cleanPhone });
    if (r.status === 200 && r.token) {
      saveSignup(String(r.signupId), { token: r.token, dayId: day.id });
      try {
        localStorage.setItem('kok_volunteer_name', cleanName);
        localStorage.setItem('kok_volunteer_phone', cleanPhone);
      } catch {}
      setSelectedDay(null);
      burstConfetti();
      showToast(`🎉 You're in for ${dayName(day.date)}! Thank you, ${firstName(cleanName)}!`);
      await refresh();
    } else if (r.error === 'full') {
      setSelectedDay(null);
      showToast(`${dayName(day.date)} just filled up — pick another day! 😅`, 'warn');
      await refresh();
    } else if (['past', 'closed', 'no_day', 'not_found'].includes(r.error)) {
      setSelectedDay(null);
      showToast(r.message, 'warn');
      await refresh();
    } else {
      // Bad name or phone: keep the form open so it can be fixed.
      console.error('Sign-up failed:', r.error || r.status);
      showToast(r.message || 'Something went wrong — please try again.', 'warn');
    }
    setSaving(false);
  };

  const handleCancel = async day => {
    const mine = mySignup(day);
    if (!mine) return;
    if (!confirm(`Cancel your spot on ${dayName(day.date)}?`)) return;
    const r = await api('/cancel', mine);
    if (r.status === 200) {
      saveSignup(mine.signupId, null);
      showToast(`Your ${dayName(day.date)} spot is open again.`);
      await refresh();
    } else if (r.error === 'not_yours') {
      // Already cancelled (maybe by the coordinator): forget it here.
      saveSignup(mine.signupId, null);
      showToast(r.message, 'warn');
      await refresh();
    } else {
      console.error('Cancel failed:', r.error || r.status);
      showToast(r.message || 'Could not cancel — please try again.', 'warn');
    }
  };

  if (loading) {
    return <div className="wk-page"><div className="wk-loading">Loading…</div></div>;
  }
  if (error || !week) {
    return (
      <div className="wk-page">
        <div className="wk-loading">
          <p>{error || 'Not found.'}</p>
          <a href="/" className="wk-link">← Back to Kitchen of Kindness</a>
        </div>
      </div>
    );
  }

  const limitedDays = days.filter(d => d.capacity != null);
  const totalCapacity = limitedDays.reduce((s, d) => s + d.capacity, 0);
  const totalFilled = limitedDays.reduce((s, d) => s + Math.min(d.capacity, d.taken), 0);
  const unlimitedCount = days.filter(d => d.capacity == null).reduce((s, d) => s + d.taken, 0);
  const todayInWeek = days.find(d => d.date === today);
  const todayLeft = todayInWeek ? spotsLeft(todayInWeek) : null;
  const pct = totalCapacity ? Math.round((totalFilled / totalCapacity) * 100) : 0;

  return (
    <div className="wk-page">
      {confetti.length > 0 && (
        <div className="wk-confetti" aria-hidden="true">
          {confetti.map(p => (
            <span
              key={p.id}
              style={{
                left: `${p.left}%`,
                animationDelay: `${p.delay}s`,
                background: p.color,
                width: p.size,
                height: p.size * 0.6,
                transform: `rotate(${p.rotate}deg)`
              }}
            />
          ))}
        </div>
      )}

      {toast && <div className={`wk-toast ${toast.kind}`}>{toast.text}</div>}

      <header className="wk-hero">
        <div className="wk-hero-emoji">{week.emoji}</div>
        <h1>{week.title}</h1>
        {week.subtitle && <p className="wk-hero-sub">{week.subtitle}</p>}
        <div className="wk-today-chip">
          Today is <strong>{longDate(today)}</strong>
          {todayInWeek && (
            <span className="wk-today-spots">
              {todayLeft === null
                ? ' · unlimited spots today!'
                : todayLeft === 0
                  ? ' · today is full 🎉'
                  : ` · ${todayLeft} ${todayLeft === 1 ? 'spot' : 'spots'} left today`}
            </span>
          )}
        </div>
        {totalCapacity > 0 && (
          <div className="wk-progress">
            <div className="wk-progress-bar"><div className="wk-progress-fill" style={{ width: `${pct}%` }} /></div>
            <div className="wk-progress-label">
              {totalFilled}/{totalCapacity} spots filled
              {unlimitedCount > 0 && ` · +${unlimitedCount} on the big day`}
            </div>
          </div>
        )}
      </header>

      <main className="wk-days">
        {days.map((day, idx) => {
          const left = spotsLeft(day);
          const past = day.date < today;
          const isToday = day.date === today;
          const full = isFull(day);
          const mine = !!mySignup(day);
          const status = past ? 'past' : isToday ? 'today' : 'upcoming';
          // Taken spots show no names: just a check, and "You" on one of them
          // when this device holds a sign-up for the day.
          const takenSpot = i => (
            <span key={`t${i}`} className="wk-spot taken">{mine && i === 0 ? 'You' : '✓'}</span>
          );
          return (
            <section
              key={day.id}
              ref={el => { cardRefs.current[day.id] = el; }}
              className={`wk-card ${status} ${full ? 'full' : ''} ${mine ? 'mine' : ''} ${day.capacity == null ? 'unlimited' : ''}`}
              style={{ animationDelay: `${idx * 70}ms` }}
            >
              <div className="wk-card-top">
                <div>
                  <div className="wk-card-day">{dayName(day.date)}</div>
                  <div className="wk-card-date">{shortDate(day.date)}</div>
                  {day.time_label && <div className="wk-card-time"><Clock className="icon" aria-hidden="true" /> {day.time_label}</div>}
                </div>
                <div className="wk-pill-stack">
                  {isToday && <span className="wk-pill today">TODAY</span>}
                  {past ? (
                    <span className="wk-pill past">Done</span>
                  ) : day.capacity == null ? (
                    <span className="wk-pill infinite">∞ Unlimited</span>
                  ) : full ? (
                    <span className="wk-pill full">FULL 🎉</span>
                  ) : (
                    <span className="wk-pill open">{left} {left === 1 ? 'spot' : 'spots'} left</span>
                  )}
                </div>
              </div>

              {day.note && <div className="wk-card-note">{day.note}</div>}

              <div className="wk-spots">
                {day.capacity != null
                  ? Array.from({ length: day.capacity }, (_, i) =>
                      i < day.taken ? takenSpot(i) : <span key={i} className={`wk-spot open ${past ? 'past' : ''}`}>+</span>
                    )
                  : (
                    <>
                      {Array.from({ length: day.taken }, (_, i) => takenSpot(i))}
                      {!past && <span className="wk-spot open">+</span>}
                    </>
                  )}
              </div>

              {day.taken > 0 && (
                <div className="wk-names">
                  {day.taken} {day.taken === 1 ? 'volunteer' : 'volunteers'}
                  {day.capacity == null ? ' so far' : ' signed up'}
                  {mine && ' — including you!'}
                </div>
              )}

              <div className="wk-card-actions">
                {mine ? (
                  <>
                    <span className="wk-youre-in">✓ You're in!</span>
                    <button className="wk-cancel" onClick={() => handleCancel(day)}>Cancel my spot</button>
                  </>
                ) : past ? (
                  <span className="wk-muted">This day has passed</span>
                ) : full ? (
                  <span className="wk-muted">All spots taken — thank you!</span>
                ) : (
                  <button className="wk-join" onClick={() => openSignup(day)}>
                    {day.capacity == null ? 'Count me in — bring friends!' : 'Count me in!'}
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </main>

      <footer className="wk-footer">
        <a href="/" className="wk-link">← Delivery sign-ups</a>
      </footer>

      {selectedDay && (
        <div className="modal-overlay" onClick={() => !saving && setSelectedDay(null)}>
          <div className="modal wk-modal" onClick={e => e.stopPropagation()}>
            <div className="wk-modal-emoji">{week.emoji}</div>
            <h2>Join us {dayName(selectedDay.date)}</h2>
            <p className="wk-modal-sub">
              {longDate(selectedDay.date)}
              {selectedDay.time_label ? ` · ${selectedDay.time_label}` : ''}
              {selectedDay.note ? ` · ${selectedDay.note}` : ''}
            </p>
            <input
              className="wk-input"
              type="text"
              placeholder="Your name"
              value={name}
              onChange={e => setName(e.target.value)}
              autoFocus={!name}
            />
            <input
              className="wk-input"
              type="tel"
              placeholder="Your phone"
              value={phone}
              onChange={e => setPhone(e.target.value)}
              autoFocus={!!name && !phone}
            />
            <div className="modal-buttons">
              <button className="btn-secondary" onClick={() => setSelectedDay(null)} disabled={saving}>Not now</button>
              <button
                className="btn-primary"
                onClick={handleSignup}
                disabled={saving || !name.trim() || !phone.trim()}
              >
                {saving ? 'Saving…' : 'Count me in! 🙌'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
