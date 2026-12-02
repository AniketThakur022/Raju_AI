// Turns stored inbox messages into what Raju shows and says.
// Rendering happens at read time so "aaj"/"kal" are relative to when the
// user actually hears it, and names use the reader's nicknames.

import { renderMessage } from './brain/replies.js';
import { describeTime } from './brain/timeparse.js';

export function createMessageRenderer({ store }) {
  return function render(msg, viewer, now) {
    const data = typeof msg.data === 'string' ? JSON.parse(msg.data || '{}') : msg.data ?? {};
    const task = msg.task_id ? store.getTask(msg.task_id) : null;
    const when = task ? describeTime(task.due_at, { now, tz: viewer.timezone }) : { text: '', speech: '' };
    const params = { ...data };
    if (task) {
      params.taskText = task.text;
      params.taskSpeech = task.speech || task.text;
      params.self = task.from_user_id === task.to_user_id;
      params.fromName = store.labelFor(viewer.id, task.from_user_id);
      params.toName = store.labelFor(viewer.id, task.to_user_id);
    }
    if (msg.kind === 'friend_joined' && msg.other_user_id) params.name = store.labelFor(viewer.id, msg.other_user_id);
    const r = renderMessage(msg.kind, params, when);
    return {
      id: msg.id,
      kind: msg.kind,
      taskId: msg.task_id,
      taskStatus: task?.status ?? null,
      canComplete: Boolean(task && task.status === 'pending' && task.to_user_id === viewer.id),
      createdAt: msg.created_at,
      heard: msg.heard_at !== null && msg.heard_at !== undefined,
      title: r.title,
      text: r.text,
      speech: r.speech,
    };
  };
}
