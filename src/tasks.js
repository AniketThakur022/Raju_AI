// Task lifecycle: assign -> (2 reminders) -> done / cancelled.
// Every user-visible event is stored as an inbox message first, then pushed,
// so nothing is lost if a phone is offline or push fails.

import { newId } from './store.js';
import { computeReminderTimes } from './reminders.js';

export function createTaskService({ store, notify, clock = () => Date.now(), logger = console }) {
  const fireAndForget = (userId, messageId) => {
    Promise.resolve(notify(userId, messageId)).catch((err) => logger.warn?.(`[notify] ${err?.message ?? err}`));
  };

  /**
   * Creates a task, schedules its reminders and tells the assignee.
   * @returns {{task:object, reminderTimes:number[]}}
   */
  function assign({ fromUserId, toUserId, text, speech, dueAt, transcript = null, now = clock() }) {
    const toUser = store.getUser(toUserId);
    if (!toUser) throw new Error('assignee not found');
    if (fromUserId !== toUserId && !store.areFriends(fromUserId, toUserId)) throw new Error('not friends');
    const id = newId('t_');
    const reminderTimes = computeReminderTimes(now, dueAt, toUser.timezone);
    let messageId = null;
    store.tx(() => {
      store.insertTask({ id, fromUserId, toUserId, text, speech, dueAt, transcript, createdAt: now });
      reminderTimes.forEach((sendAt, i) =>
        store.insertReminder({ taskId: id, seq: i + 1, isLast: i === reminderTimes.length - 1, sendAt }),
      );
      if (fromUserId !== toUserId) {
        messageId = store.insertMessage({ userId: toUserId, kind: 'task_assigned', taskId: id, otherUserId: fromUserId, now });
      }
    });
    if (messageId) fireAndForget(toUserId, messageId);
    return { task: store.getTask(id), reminderTimes };
  }

  /** Assignee marks a task done; the assigner is told. */
  function complete(taskId, byUserId, now = clock()) {
    const task = store.getTask(taskId);
    if (!task || task.to_user_id !== byUserId) return { ok: false, error: 'not_found' };
    if (task.status !== 'pending') return { ok: false, error: 'not_pending', task };
    let messageId = null;
    store.tx(() => {
      store.setTaskStatus(taskId, 'done', now);
      store.cancelRemindersForTask(taskId, now);
      if (task.from_user_id !== task.to_user_id) {
        messageId = store.insertMessage({ userId: task.from_user_id, kind: 'task_done', taskId, otherUserId: byUserId, now });
      }
    });
    if (messageId) fireAndForget(task.from_user_id, messageId);
    return { ok: true, task: store.getTask(taskId) };
  }

  /** Assigner withdraws a task; the assignee is told. */
  function cancel(taskId, byUserId, now = clock()) {
    const task = store.getTask(taskId);
    if (!task || task.from_user_id !== byUserId) return { ok: false, error: 'not_found' };
    if (task.status !== 'pending') return { ok: false, error: 'not_pending', task };
    let messageId = null;
    store.tx(() => {
      store.setTaskStatus(taskId, 'cancelled', now);
      store.cancelRemindersForTask(taskId, now);
      if (task.from_user_id !== task.to_user_id) {
        messageId = store.insertMessage({ userId: task.to_user_id, kind: 'task_cancelled', taskId, otherUserId: byUserId, now });
      }
    });
    if (messageId) fireAndForget(task.to_user_id, messageId);
    return { ok: true, task: store.getTask(taskId) };
  }

  /**
   * Sends every reminder whose time has come. Called by the scheduler.
   * Reminders for finished tasks, or whose deadline already passed while the
   * server was down, are dropped instead of sent.
   */
  async function runDueReminders(now = clock()) {
    const due = store.dueReminders(now);
    const deliveries = [];
    for (const r of due) {
      const task = store.getTask(r.task_id);
      if (!task || task.status !== 'pending' || task.due_at <= now) {
        store.cancelReminder(r.id, now);
        continue;
      }
      const messageId = store.tx(() => {
        if (!store.markReminderSent(r.id, now)) return null;
        return store.insertMessage({
          userId: task.to_user_id,
          kind: 'reminder',
          taskId: task.id,
          otherUserId: task.from_user_id,
          data: { seq: r.seq, last: Boolean(r.is_last) },
          now,
        });
      });
      if (messageId) deliveries.push(Promise.resolve(notify(task.to_user_id, messageId)).catch(() => {}));
    }
    await Promise.all(deliveries);
    return deliveries.length;
  }

  return { assign, complete, cancel, runDueReminders };
}

export function startScheduler(taskService, { intervalMs = 20_000, logger = console } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const n = await taskService.runDueReminders();
      if (n) logger.info?.(`[scheduler] sent ${n} reminder(s)`);
    } catch (err) {
      logger.error?.(`[scheduler] ${err?.stack ?? err}`);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return () => clearInterval(timer);
}
