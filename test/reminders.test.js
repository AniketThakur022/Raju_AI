import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeReminderTimes } from '../src/reminders.js';
import { zonedToEpoch, zonedParts } from '../src/brain/timeparse.js';

const tz = 'Asia/Kolkata';
const at = (day, hour, minute = 0) => zonedToEpoch({ year: 2026, month: 12, day, hour, minute }, tz);
const hm = (ms) => {
  const p = zonedParts(ms, tz);
  return `${p.day} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

test('two reminders: halfway, and shortly before the deadline', () => {
  // Assigned Wed 2 Dec 10:00, due Wed 2 Dec 20:00 (10 h window)
  const times = computeReminderTimes(at(2, 10), at(2, 20), tz);
  assert.deepEqual(times.map(hm), ['2 15:00', '2 19:00']);
});

test('second reminder is at most one hour before a far deadline', () => {
  // Assigned Mon 30 Nov... use 2 Dec 09:00 -> due 6 Dec 21:00
  const times = computeReminderTimes(at(2, 9), at(6, 21), tz);
  assert.equal(times.length, 2);
  assert.equal(hm(times[1]), '6 20:00');
});

test('a halfway reminder that falls at night moves to 07:00', () => {
  // Assigned Wed 15:00, due Thu 17:00 -> halfway is Thu 04:00 (quiet hours)
  const times = computeReminderTimes(at(2, 15), at(3, 17), tz);
  assert.deepEqual(times.map(hm), ['3 07:00', '3 16:00']);
});

test('a night-time deadline keeps reminders near it, but moves the first one to the evening', () => {
  // Assigned Wed 20:00, due Thu 02:00 (user chose a night deadline)
  const times = computeReminderTimes(at(2, 20), at(3, 2), tz);
  assert.equal(hm(times[0]), '2 21:30');
  assert.ok(times[1] < at(3, 2) && times[1] > times[0]);
});

test('short deadlines still get two reminders; very short ones get none', () => {
  const t0 = at(2, 12);
  const ten = computeReminderTimes(t0, t0 + 10 * 60_000, tz);
  assert.equal(ten.length, 2);
  assert.ok(ten[0] > t0 && ten[0] < ten[1] && ten[1] < t0 + 10 * 60_000);
  assert.deepEqual(computeReminderTimes(t0, t0 + 2 * 60_000, tz), []);
});

test('reminders are always in order, after assignment and before the deadline', () => {
  const start = at(2, 0);
  for (let h = 0; h < 48; h += 1) {
    for (const windowMin of [4, 15, 45, 90, 240, 600, 1500, 3000, 10000]) {
      const created = start + h * 3_600_000 + 7 * 60_000;
      const due = created + windowMin * 60_000;
      const times = computeReminderTimes(created, due, tz);
      let prev = created;
      for (const t of times) {
        assert.ok(t > prev, `order: created ${hm(created)} window ${windowMin}m -> ${times.map(hm)}`);
        prev = t;
      }
      assert.ok(prev < due, `before deadline: ${hm(created)} +${windowMin}m`);
    }
  }
});
