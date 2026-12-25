'use client';

// Public volunteer sign-up page. Everything comes from /api/volunteer, which
// shows each delivery only as open/taken/delivered with its group number and
// city/area: no addresses, phones, family numbers or volunteer names. After
// signing up, the coordinator sends each driver their addresses in WhatsApp.
//
// Claiming a slot returns a token, kept on this device in localStorage
// ('kok_claims'); a slot is "yours" when you hold its token, and only the
// token can cancel it or mark it delivered.

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ArrowLeft, ArrowRight, Check, Star } from 'lucide-react';
import { groupBadge } from '../lib/groups';
import { parseDate, toDateStr } from '../lib/weeks';
import Wordmark from './Wordmark';

const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SEASON_START = new Date(2026, 0, 25);
const SEASON_END = new Date(2026, 5, 30);
const MAX_RANGE_DAYS = 400; // the most /api/volunteer serves at once
const AHEAD_DAYS = 120; // sign-up opens this many days ahead (checked on the server too)
const CLAIMS_KEY = 'kok_claims';
const DAY_MS = 24 * 60 * 60 * 1000;
const NO_TOTALS = { total: 0, filled: 0, delivered: 0, open: 0 };
const WHATSAPP_NOTE = 'The coordinator will send you the address in WhatsApp.';

// Generate dates from Jan 25 to Jun 30, 2026 (Sun-Thu only)
const generateDeliveryDates = () => {
  const dates = [];
  const start = new Date(2026, 0, 25);
  const end = new Date(2026, 5, 30);

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const day = d.getDay();
    if (day >= 0 && day <= 4) {
      dates.push(new Date(d));
    }
  }
  return dates;
};

const deliveryDates = generateDeliveryDates();

// Get today or nearest delivery day
const getInitialDate = () => {
  const today = new Date();
  // Check if today is a delivery day (Sun-Thu)
  if (today.getDay() >= 0 && today.getDay() <= 4) {
    return today;
  }
  // If Friday or Saturday, show next Sunday
  const daysUntilSunday = 7 - today.getDay();
  const nextSunday = new Date(today);
  nextSunday.setDate(today.getDate() + daysUntilSunday);
  return nextSunday;
};

const addDays = (date, n) => {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
};
const daysFrom = (a, b) => Math.round((parseDate(b) - parseDate(a)) / DAY_MS);

// One request for everything on screen: the season (for the totals) plus the
// day and week shown. Past the API's limit, what's on screen wins.
function rangeFor(day, weekStart) {
  const span = dates => {
    const strs = dates.map(toDateStr).sort();
    return { from: strs[0], to: strs[strs.length - 1] };
  };
  const shown = [day, weekStart, addDays(weekStart, 6)];
  const all = span([...shown, SEASON_START, SEASON_END]);
  return daysFrom(all.from, all.to) + 1 <= MAX_RANGE_DAYS ? all : span(shown);
}

// Deliveries can be marked delivered on the day or after, not ahead.
const isFutureDay = date => daysFrom(toDateStr(new Date()), toDateStr(date)) > 0;

// 'open', 'closed' (the day has passed) or 'later' (not open yet).
function signUpWindow(date) {
  const ahead = daysFrom(toDateStr(new Date()), toDateStr(date));
  return ahead < 0 ? 'closed' : ahead > AHEAD_DAYS ? 'later' : 'open';
}

// Your claims on this device: { 'YYYY-MM-DD|slotId': token }.
function readClaims() {
  try {
    const v = JSON.parse(localStorage.getItem(CLAIMS_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeClaims(claims) {
  try {
    localStorage.setItem(CLAIMS_KEY, JSON.stringify(claims));
  } catch {
    // Private mode: the claim still counts, but can't be changed from here later.
  }
}

const claimKey = (dateStr, slotId) => `${dateStr}|${slotId}`;

// GET (no body) or POST to /api/volunteer...; always { status, ...json }.
async function api(path, body) {
  const init = body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : {};
  try {
    const res = await fetch(`/api/volunteer${path}`, { ...init, cache: 'no-store', credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    return { ...data, status: res.status };
  } catch {
    return { status: 0, error: 'network', message: 'No connection. Check the internet and try again.' };
  }
}

// Group badge for a public slot (pickup slots come with area 'Pickup').
const slotBadge = slot => groupBadge(slot.group, { address: slot.area });
// The slot's coarse label: its city or area. The address comes in WhatsApp.
const slotPlace = slot => (slot.area === 'Pickup' ? 'Pickup at the kitchen' : slot.area || 'Delivery');

export default function Home() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [sheet, setSheet] = useState({ days: {} });
  const [claims, setClaims] = useState({});
  const [viewMode, setViewMode] = useState('today'); // 'today' or 'week'
  const [currentDate, setCurrentDate] = useState(getInitialDate());
  const [currentWeekStart, setCurrentWeekStart] = useState(() => {
    const today = new Date();
    const sunday = new Date(today);
    sunday.setDate(today.getDate() - today.getDay());
    return sunday;
  });
  const [showSignupModal, setShowSignupModal] = useState(false);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [selected, setSelected] = useState(null); // { date, id }
  const [volunteerName, setVolunteerName] = useState('');
  const [volunteerPhone, setVolunteerPhone] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null); // { text, warn }

  // Load saved volunteer info, and this device's claims (dropping old ones)
  useEffect(() => {
    try {
      const savedName = localStorage.getItem('kok_volunteer_name');
      const savedPhone = localStorage.getItem('kok_volunteer_phone');
      if (savedName) setVolunteerName(savedName);
      if (savedPhone) setVolunteerPhone(savedPhone);
    } catch {
      // Private mode: nothing saved.
    }
    const cutoff = toDateStr(addDays(new Date(), -60));
    const kept = Object.fromEntries(
      Object.entries(readClaims()).filter(([k, v]) => typeof v === 'string' && k.slice(0, 10) >= cutoff)
    );
    writeClaims(kept);
    setClaims(kept);
  }, []);

  // Deep link from the kitchen's WhatsApp checklist: /?date=YYYY-MM-DD opens
  // the claim list for that day. Parsed in local time (no toISOString shift);
  // invalid, Fri/Sat, or out-of-season dates fall back to default behavior.
  useEffect(() => {
    const dateStr = new URLSearchParams(window.location.search).get('date');
    if (!dateStr) return;
    const parts = dateStr.split('-').map(Number);
    if (parts.length !== 3 || parts.some(n => Number.isNaN(n))) return;
    const [y, m, d] = parts;
    const parsed = new Date(y, m - 1, d);
    if (parsed.getDay() > 4) return;
    if (parsed < new Date(2026, 0, 25) || parsed > new Date(2026, 5, 30)) return;
    setCurrentDate(parsed);
    setViewMode('today');
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const showToast = (text, warn = false) => setToast({ text, warn });

  // Load the sheet. Only the newest request counts, so a slow older answer
  // can't undo a sign-up made meanwhile.
  const range = useMemo(() => rangeFor(currentDate, currentWeekStart), [currentDate, currentWeekStart]);
  const loadSeq = useRef(0);
  const loadSheet = useCallback(async () => {
    const seq = ++loadSeq.current;
    const r = await api(`?from=${range.from}&to=${range.to}`);
    if (seq !== loadSeq.current) return;
    if (r.status === 200 && Array.isArray(r.days)) {
      setSheet({ days: Object.fromEntries(r.days.map(d => [d.date, d])) });
      setLoadError('');
    } else {
      setLoadError(r.message || 'Could not load the schedule. Please try again.');
    }
    setLoading(false);
  }, [range.from, range.to]);

  useEffect(() => {
    loadSheet();
  }, [loadSheet]);

  // Change this device's claims, merged with what's stored (another tab may
  // have signed up meanwhile).
  const changeClaims = change => {
    const next = change(readClaims());
    writeClaims(next);
    setClaims(next);
  };
  const dropClaim = key =>
    changeClaims(c => {
      const next = { ...c };
      delete next[key];
      return next;
    });

  // Show a change right away; the reload that follows confirms it.
  const patchSlot = (dateStr, id, patch) =>
    setSheet(prev => {
      const day = prev.days[dateStr];
      if (!day) return prev;
      const slots = day.slots.map(s => (s.id === id ? { ...s, ...patch } : s));
      const filled = slots.filter(s => s.taken).length;
      const totals = { total: slots.length, filled, delivered: slots.filter(s => s.delivered).length, open: slots.length - filled };
      return { ...prev, days: { ...prev.days, [dateStr]: { ...day, slots, totals } } };
    });

  const getSlotsForDate = date => sheet.days[toDateStr(date)]?.slots || [];
  const getStatsForDate = date => sheet.days[toDateStr(date)]?.totals || NO_TOTALS;
  const isMine = (date, slot) => slot.taken && !!claims[claimKey(toDateStr(date), slot.id)];

  const selectedSlot = selected ? getSlotsForDate(selected.date).find(s => s.id === selected.id) : null;

  const handleSlotClick = (date, slot) => {
    if (slot.taken) {
      setSelected({ date, id: slot.id });
      setShowDetailsModal(true);
      return;
    }
    const when = signUpWindow(date);
    if (when === 'closed') return showToast('Sign-up for this day is closed.', true);
    if (when === 'later') return showToast(`Sign-up opens ${AHEAD_DAYS} days ahead. Please pick an earlier day.`, true);
    setSelected({ date, id: slot.id });
    setFormError('');
    setShowSignupModal(true);
  };

  const handleSignup = async () => {
    const name = volunteerName.trim();
    const phone = volunteerPhone.trim();
    if (!name || !phone) {
      setFormError('Please enter your name and phone number.');
      return;
    }
    if (busy || !selected) return;
    const dateStr = toDateStr(selected.date);
    const slotId = selected.id;
    setBusy(true);
    setFormError('');
    const r = await api('/claim', { date: dateStr, slot: slotId, name, phone });
    setBusy(false);

    if (r.status === 200 && r.token) {
      changeClaims(c => ({ ...c, [claimKey(dateStr, slotId)]: r.token }));
      // Remember volunteer info for next time
      try {
        localStorage.setItem('kok_volunteer_name', name);
        localStorage.setItem('kok_volunteer_phone', phone);
      } catch {
        // Private mode: nothing to remember.
      }
      patchSlot(dateStr, slotId, { taken: true, delivered: false });
      setShowSignupModal(false);
      showToast(`You're signed up, thank you! ${WHATSAPP_NOTE}`);
      loadSheet();
      return;
    }
    if (r.status === 409 || r.status === 404) {
      // Someone just took it, or it left the list: show the latest sheet.
      setShowSignupModal(false);
      showToast(r.message || 'Someone just signed up for this delivery. Please pick another one.', true);
      loadSheet();
      return;
    }
    setFormError(r.message || 'Error signing up. Please try again.');
  };

  // Cancel or mark delivered: only with this device's token for the slot.
  const changeOwn = async (date, slot, action) => {
    const dateStr = toDateStr(date);
    const key = claimKey(dateStr, slot.id);
    const token = claims[key];
    if (!token || busy) return;
    setBusy(true);
    const r = await api(`/${action}`, { date: dateStr, slot: slot.id, token });
    setBusy(false);

    if (r.status === 200) {
      if (action === 'cancel') {
        dropClaim(key);
        patchSlot(dateStr, slot.id, { taken: false, delivered: false });
        showToast('Your sign-up is cancelled. Thank you for letting us know!');
      } else {
        patchSlot(dateStr, slot.id, { delivered: true });
        showToast('Delivered. Thank you so much!');
      }
      setShowDetailsModal(false);
      loadSheet();
      return;
    }
    if (r.status === 403) {
      // Not this device's claim anymore (e.g. the coordinator changed it).
      dropClaim(key);
      setShowDetailsModal(false);
      loadSheet();
    }
    if (r.status === 409) loadSheet();
    showToast(r.message || 'Something went wrong. Please try again.', true);
  };

  const getWeekDates = () => {
    const dates = [];
    const start = new Date(currentWeekStart);
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      const day = d.getDay();
      if (day >= 0 && day <= 4) {
        dates.push(d);
      }
    }
    return dates;
  };

  const navigateWeek = (direction) => {
    const newStart = new Date(currentWeekStart);
    newStart.setDate(currentWeekStart.getDate() + (direction * 7));
    if (newStart >= new Date(2026, 0, 25) && newStart <= new Date(2026, 5, 30)) {
      setCurrentWeekStart(newStart);
    }
  };

  // Navigate single day
  const navigateDay = (direction) => {
    let newDate = new Date(currentDate);
    do {
      newDate.setDate(newDate.getDate() + direction);
    } while (newDate.getDay() === 5 || newDate.getDay() === 6); // Skip Fri/Sat

    // Keep within delivery date range
    if (newDate >= new Date(2026, 0, 25) && newDate <= new Date(2026, 5, 30)) {
      setCurrentDate(newDate);
    }
  };

  const goToToday = () => {
    setCurrentDate(getInitialDate());
    setViewMode('today');
  };

  const formatDate = (date) => {
    return `${monthNames[date.getMonth()]} ${date.getDate()}`;
  };

  const formatFullDate = (date) => {
    return `${dayNames[date.getDay()]}, ${monthNames[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
  };

  const isToday = (date) => {
    const today = new Date();
    return date.toDateString() === today.toDateString();
  };

  // Season totals (the week view's stats bar)
  const getStats = () => {
    let totalSlots = 0;
    let filledSlots = 0;
    let delivered = 0;
    deliveryDates.forEach(date => {
      const t = getStatsForDate(date);
      totalSlots += t.total;
      filledSlots += t.filled;
      delivered += t.delivered;
    });
    return { totalSlots, filledSlots, delivered };
  };

  // One slot card: group badge + area + Open / Taken / Delivered / Yours.
  const renderSlot = (date, slot, large) => {
    const mine = isMine(date, slot);
    const badge = slotBadge(slot);
    const state = slot.delivered ? 'slot-delivered' : slot.taken ? 'slot-taken' : 'slot-open';
    return (
      <div
        key={slot.id}
        className={`slot ${large ? 'slot-large ' : ''}${state}${mine ? ' slot-mine' : ''}`}
        onClick={() => handleSlotClick(date, slot)}
      >
        <div className="slot-main">
          <div className="slot-family">
            {slotPlace(slot)}
            <span className={badge.className}>{badge.text}</span>
          </div>
        </div>
        {!slot.taken ? (
          <div className="slot-volunteer">
            {/* The tap bubbles up to the row, which opens the sign-up form. */}
            {signUpWindow(date) === 'open'
              ? <button type="button" className="slot-signup">Sign up</button>
              : <span className="open-badge">Open</span>}
          </div>
        ) : mine ? (
          <>
            <div className="slot-volunteer">
              <div className="volunteer-info">
                <span className="volunteer-name"><Star className="icon" aria-hidden="true" /> Yours</span>
                {slot.delivered && <span className="delivered-badge"><Check className="icon" aria-hidden="true" /> Delivered</span>}
              </div>
              {!slot.delivered && (
                <div className="slot-actions">
                  {!isFutureDay(date) && (
                    <button
                      className="deliver-btn"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        changeOwn(date, slot, 'delivered');
                      }}
                    >
                      Mark delivered
                    </button>
                  )}
                  <button
                    className="remove-btn"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      changeOwn(date, slot, 'cancel');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
            {!slot.delivered && <div className="slot-note">{WHATSAPP_NOTE}</div>}
          </>
        ) : (
          <div className="slot-volunteer">
            <div className="volunteer-info">
              <span className="volunteer-name"><Check className="icon" aria-hidden="true" /> {slot.delivered ? 'Delivered' : 'Taken'}</span>
            </div>
          </div>
        )}
      </div>
    );
  };

  // Loading Screen
  if (loading) {
    return (
      <div className="loading">
        <div className="loading-spinner"></div>
        <p>Loading schedule...</p>
      </div>
    );
  }

  const stats = getStats();
  const todayStats = getStatsForDate(currentDate);
  const selectedMine = selectedSlot ? isMine(selected.date, selectedSlot) : false;

  return (
    <main className="public">
      <header className="header">
        <Wordmark />
        <h1>Volunteer Delivery Sign-Up</h1>
        <p>After you sign up, the coordinator will send you the address in WhatsApp.</p>
      </header>

      {toast && (
        <div className={`wk-toast vol-toast${toast.warn ? ' warn' : ''}`} role="status">
          {toast.text}
        </div>
      )}

      {loadError && (
        <div className="vol-error" role="alert">
          <span>{loadError}</span>
          <button onClick={loadSheet}>Try again</button>
        </div>
      )}

      {/* View Toggle */}
      <div className="view-toggle">
        <button
          className={`toggle-btn ${viewMode === 'today' ? 'active' : ''}`}
          onClick={() => setViewMode('today')}
        >
          Today
        </button>
        <button
          className={`toggle-btn ${viewMode === 'week' ? 'active' : ''}`}
          onClick={() => setViewMode('week')}
        >
          Week View
        </button>
      </div>

      {/* Today View */}
      {viewMode === 'today' && (
        <>
          {/* Today Stats */}
          <div className="today-stats-bar">
            <div className="today-date-display">
              <span className="today-day">{formatFullDate(currentDate)}</span>
              {isToday(currentDate) && <span className="today-badge-large">Today</span>}
            </div>
            <div className="today-stats">
              <div className="today-stat">
                <span className="today-stat-value">{todayStats.filled}</span>
                <span className="today-stat-label">Filled</span>
              </div>
              <div className="today-stat">
                <span className="today-stat-value open">{todayStats.open}</span>
                <span className="today-stat-label">Open</span>
              </div>
              <div className="today-stat">
                <span className="today-stat-value delivered">{todayStats.delivered}</span>
                <span className="today-stat-label">Delivered</span>
              </div>
            </div>
          </div>

          <div>
            {/* Day Navigation */}
            <div className="day-nav">
              <button onClick={() => navigateDay(-1)}>
                <ArrowLeft className="icon" aria-hidden="true" /> Previous Day
              </button>
              {!isToday(currentDate) && (
                <button className="today-btn" onClick={goToToday}>
                  Go to Today
                </button>
              )}
              <button onClick={() => navigateDay(1)}>
                Next Day <ArrowRight className="icon" aria-hidden="true" />
              </button>
            </div>

            {/* Single Day Slots */}
            <div className="today-slots">
              {getSlotsForDate(currentDate).map(slot => renderSlot(currentDate, slot, true))}
            </div>
          </div>
        </>
      )}

      {/* Week View */}
      {viewMode === 'week' && (
        <>
          <div className="stats-bar">
            <div className="stat">
              <div className="stat-value">{stats.filledSlots}</div>
              <div className="stat-label">Slots Filled</div>
            </div>
            <div className="stat">
              <div className="stat-value">{stats.totalSlots - stats.filledSlots}</div>
              <div className="stat-label">Slots Open</div>
            </div>
            <div className="stat">
              <div className="stat-value">{stats.delivered}</div>
              <div className="stat-label">Delivered</div>
            </div>
          </div>

          <div>
            <div className="week-nav">
              <button
                onClick={() => navigateWeek(-1)}
                disabled={currentWeekStart <= new Date(2026, 0, 25)}
              >
                <ArrowLeft className="icon" aria-hidden="true" /> Previous Week
              </button>
              <span className="week-title">
                Week of {formatDate(currentWeekStart)}, {currentWeekStart.getFullYear()}
              </span>
              <button
                onClick={() => navigateWeek(1)}
                disabled={currentWeekStart >= new Date(2026, 5, 28)}
              >
                Next Week <ArrowRight className="icon" aria-hidden="true" />
              </button>
            </div>

            <div className="calendar-grid">
              {getWeekDates().map(date => (
                <div className="day-column" key={date.toISOString()}>
                  <div className="day-header">
                    <span className="day-name">
                      {dayNames[date.getDay()]}
                      {isToday(date) && <span className="today-badge">Today</span>}
                    </span>
                    <div className="day-date">{formatDate(date)}, {date.getFullYear()}</div>
                  </div>
                  <div className="slots-container">
                    {getSlotsForDate(date).map(slot => renderSlot(date, slot, false))}
                  </div>
                </div>
              ))}
            </div>

            {stats.filledSlots > 0 && (
              <div className="leaderboard">
                <h3>Our Amazing Volunteers</h3>
                <p>
                  <strong>{stats.filledSlots}</strong> deliver{stats.filledSlots === 1 ? 'y' : 'ies'} signed up. Thank you!
                </p>
              </div>
            )}
          </div>
        </>
      )}

      {showSignupModal && selectedSlot && (
        <div className="modal-overlay" onClick={() => setShowSignupModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h2>Sign Up for Delivery</h2>
            <p className="modal-subtitle">Thank you for volunteering!</p>

            <div className="modal-info">
              <div className="modal-info-row">
                <span className="modal-info-label">Date</span>
                <span className="modal-info-value">
                  {dayNames[selected.date.getDay()]}, {formatDate(selected.date)}
                </span>
              </div>
              <div className="modal-info-row">
                <span className="modal-info-label">Delivery</span>
                <span className="modal-info-value">
                  {slotPlace(selectedSlot)}
                  <span className={slotBadge(selectedSlot).className}>{slotBadge(selectedSlot).text}</span>
                </span>
              </div>
            </div>

            <p className="slot-note">After you sign up, the coordinator will send you the address in WhatsApp.</p>

            <input
              type="text"
              placeholder="Enter your name"
              value={volunteerName}
              maxLength={80}
              onChange={(e) => setVolunteerName(e.target.value)}
              autoFocus
            />

            <input
              type="tel"
              placeholder="Enter your phone number"
              value={volunteerPhone}
              maxLength={30}
              onChange={(e) => setVolunteerPhone(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSignup()}
            />

            {formError && <p className="password-error">{formError}</p>}

            <div className="modal-buttons">
              <button className="btn-secondary" onClick={() => setShowSignupModal(false)}>
                Cancel
              </button>
              <button className="btn-primary main-action" onClick={handleSignup} disabled={busy}>
                {busy ? 'Signing up…' : 'Sign Up'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDetailsModal && selectedSlot && (
        <div className="modal-overlay" onClick={() => setShowDetailsModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h2>{selectedMine ? 'Your Delivery' : 'Delivery Details'}</h2>
            <p className="modal-subtitle">
              {selectedSlot.delivered
                ? 'This delivery is complete!'
                : selectedMine
                  ? 'Thank you for signing up!'
                  : 'A volunteer is already taking this one. Thank you!'}
            </p>

            <div className="modal-info">
              <div className="modal-info-row">
                <span className="modal-info-label">Date</span>
                <span className="modal-info-value">
                  {dayNames[selected.date.getDay()]}, {formatDate(selected.date)}
                </span>
              </div>
              <div className="modal-info-row">
                <span className="modal-info-label">Delivery</span>
                <span className="modal-info-value">
                  {slotPlace(selectedSlot)}
                  <span className={slotBadge(selectedSlot).className}>{slotBadge(selectedSlot).text}</span>
                </span>
              </div>
              <div className="modal-info-row">
                <span className="modal-info-label">Status</span>
                <span className="modal-info-value">
                  {selectedSlot.delivered ? 'Delivered' : selectedMine ? 'Yours' : 'Taken'}
                </span>
              </div>
            </div>

            {selectedMine && !selectedSlot.delivered && <p className="slot-note">{WHATSAPP_NOTE}</p>}

            <div className="modal-buttons">
              <button className="btn-secondary" onClick={() => setShowDetailsModal(false)}>
                Close
              </button>
              {selectedMine && !selectedSlot.delivered && !isFutureDay(selected.date) && (
                <button
                  className="btn-primary btn-delivered"
                  disabled={busy}
                  onClick={() => changeOwn(selected.date, selectedSlot, 'delivered')}
                >
                  Mark as Delivered
                </button>
              )}
            </div>
            {selectedMine && !selectedSlot.delivered && (
              <button
                className="remove-btn modal-cancel-claim"
                disabled={busy}
                onClick={() => changeOwn(selected.date, selectedSlot, 'cancel')}
              >
                Cancel my sign-up
              </button>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
