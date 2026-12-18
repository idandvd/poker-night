// The dealing timer (15 minutes by default). Pure functions over a small object, kept per phone
// in localStorage: { total, left, endAt } – endAt is set while it runs, left while it is stopped.

export const TIMER_MINUTES = 15;

export const timerNew = (minutes = TIMER_MINUTES) => ({ total: minutes * 60000, left: minutes * 60000, endAt: null });

/** Milliseconds left at `now` (never below 0). */
export const timerLeft = (t, now) => Math.max(0, t.endAt == null ? t.left : t.endAt - now);
export const timerRunning = (t, now) => t.endAt != null && timerLeft(t, now) > 0;
export const timerDone = (t, now) => timerLeft(t, now) === 0;

export function timerStart(t, now) {
  const left = timerLeft(t, now);
  return { ...t, left: left || t.total, endAt: now + (left || t.total) };
}
export const timerPause = (t, now) => ({ ...t, left: timerLeft(t, now), endAt: null });
export const timerReset = t => ({ ...t, left: t.total, endAt: null });

/** 899500 → "15:00", 59000 → "0:59" (rounded up, so it shows 0:00 only at the end). */
export function clock(ms) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
