// When does Raju remind someone about a task?
//
// Two reminders between "assigned" and "deadline":
//   1st: halfway to the deadline
//   2nd: shortly before the deadline (10% of the time window, at most 1 hour before)
// Neither should wake people up: a reminder that falls in quiet hours
// (22:00–07:00 in the assignee's time zone) moves to 07:00 that morning, or
// to 21:30 the evening before, as long as it still fits before the deadline.
// If the deadline itself is at night, the reminder stays where it is.

import { zonedParts, zonedToEpoch, addLocalDays } from './brain/timeparse.js';

export const QUIET_START_HOUR = 22;
export const QUIET_END_HOUR = 7;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Deadlines closer than this get no extra reminders (only the first message). */
export const MIN_WINDOW_FOR_REMINDERS = 3 * MINUTE;

function inQuietHours(t, tz) {
  const { hour } = zonedParts(t, tz);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

function moveOutOfQuietHours(t, { notBefore, notAfter, tz }) {
  if (!inQuietHours(t, tz)) return t;
  const { hour } = zonedParts(t, tz);
  const lateNight = hour >= QUIET_START_HOUR;
  const morning = zonedToEpoch({ ...addLocalDays(t, lateNight ? 1 : 0, tz), hour: QUIET_END_HOUR, minute: 0 }, tz);
  if (morning >= notBefore && morning <= notAfter) return morning;
  const evening = zonedToEpoch({ ...addLocalDays(t, lateNight ? 0 : -1, tz), hour: QUIET_START_HOUR - 1, minute: 30 }, tz);
  if (evening >= notBefore && evening <= notAfter) return evening;
  return t;
}

function round(t, window) {
  const step = window >= 2 * HOUR ? 5 * MINUTE : MINUTE;
  return Math.round(t / step) * step;
}

/**
 * @param {number} createdAt epoch ms when the task was assigned
 * @param {number} dueAt     epoch ms deadline
 * @param {string} tz        assignee's IANA time zone
 * @returns {number[]} 0, 1 or 2 reminder times (epoch ms), ascending
 */
export function computeReminderTimes(createdAt, dueAt, tz) {
  const window = dueAt - createdAt;
  if (window < MIN_WINDOW_FOR_REMINDERS) return [];

  const firstPlain = round(createdAt + window / 2, window);
  let second = round(dueAt - Math.min(window / 10, HOUR), window);
  second = Math.min(second, dueAt - MINUTE / 2);
  second = moveOutOfQuietHours(second, { notBefore: firstPlain + MINUTE, notAfter: dueAt - MINUTE, tz });
  let first = Math.max(firstPlain, createdAt + MINUTE);
  first = moveOutOfQuietHours(first, { notBefore: createdAt + MINUTE, notAfter: second - MINUTE, tz });

  if (second - first < MINUTE) return [second];
  return [first, second];
}
