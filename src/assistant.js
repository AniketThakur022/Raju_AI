// The conversation manager: turns an understood utterance into an action
// and Raju's reply. Multi-step conversations ("Kab tak?", "Kaunsa Rahul?",
// "Bhej doon?") keep a short-lived draft in the database.

import { matchFriend, friendLabel, normalize, phoneticKey } from './brain/text.js';
import { describeTime } from './brain/timeparse.js';
import { replies } from './brain/replies.js';

const STATE_TTL_MS = 5 * 60_000;
const RECENT_DONE_MS = 7 * 24 * 60 * 60_000;
const MAX_RETRIES = 2;

const YES_NO = [
  { label: 'Haan, bhejo', say: 'haan' },
  { label: 'Nahi', say: 'nahi' },
];
const DUE_CHOICES = [
  { label: '2 ghante mein', say: '2 ghante mein' },
  { label: 'Kal tak', say: 'kal tak' },
  { label: 'Parso tak', say: 'parso tak' },
];

const combine = (a, b) => ({ text: `${a.text} ${b.text}`, speech: `${a.speech} ${b.speech}` });
const say = (reply, extra = {}) => ({ reply, ...extra });
const fullLabel = (f) => (f.nickname ? `${f.nickname} (${f.name})` : f.name);
const taskWords = (t) => ({ text: t.text, speech: t.speech || t.text });

/** Ranks tasks by how many words of the query they share ("project wala"). */
function rankTasks(query, tasks) {
  const qWords = normalize(query).split(' ').filter((w) => w.length > 1).map(phoneticKey).filter(Boolean);
  if (!qWords.length) return [];
  const scored = tasks.map((t) => {
    const tWords = new Set(normalize(t.text).split(' ').map(phoneticKey));
    if (t.speech) for (const w of normalize(t.speech).split(' ')) tWords.add(phoneticKey(w));
    return { t, score: qWords.filter((w) => tWords.has(w)).length };
  });
  const best = Math.max(...scored.map((s) => s.score));
  return best > 0 ? scored.filter((s) => s.score === best).map((s) => s.t) : [];
}

export function createAssistant({ store, brain, tasks, clock = () => Date.now() }) {
  function ask(awaiting, draft, reply, { quickReplies = [], stateExtra = {} } = {}) {
    return { reply, state: { awaiting, draft, ...stateExtra }, quickReplies };
  }

  function reask(ctx, reply, quickReplies = []) {
    const retries = (ctx.state.retries ?? 0) + 1;
    if (retries > MAX_RETRIES) return say(replies.gaveUp());
    return { reply, state: { ...ctx.state, retries }, quickReplies };
  }

  function friendChoices(friends) {
    return friends.slice(0, 4).map((f) => ({ label: friendLabel(f), say: friendLabel(f) }));
  }

  // Fills in whatever the draft is missing, one question at a time.
  function advance(user, draft, ctx) {
    let d = { ...draft };
    if (!d.forSelf) {
      if (!ctx.friends.length) return say(replies.noFriends());
      if (!d.friendId) {
        if (!d.friendName) return ask('friend', d, replies.askFriend(), { quickReplies: friendChoices(ctx.friends) });
        const m = matchFriend(d.friendName, ctx.friends);
        if (m.status === 'none') {
          return ask(
            'friend',
            { ...d, friendName: null },
            combine(replies.friendNotFound(d.friendName, ctx.friends.map(friendLabel)), replies.askFriend()),
            { quickReplies: friendChoices(ctx.friends) },
          );
        }
        if (m.status === 'ambiguous') {
          const labels = m.candidates.map(fullLabel);
          return ask('which_friend', d, replies.askWhichFriend(labels), {
            stateExtra: { options: m.candidates.map((c) => c.id), optionLabels: labels },
            quickReplies: labels.map((label, i) => ({ label, say: String(i + 1) })),
          });
        }
        d = { ...d, friendId: m.friend.id };
      }
    }
    const friend = d.forSelf ? null : ctx.friends.find((f) => f.id === d.friendId);
    if (!d.forSelf && !friend) return say(replies.noFriends());
    if (!d.taskText) {
      return ask('task', d, d.forSelf ? replies.askTaskSelf() : replies.askTask(friendLabel(friend)));
    }
    if (!d.dueAt) return ask('due', d, replies.askDue(), { quickReplies: DUE_CHOICES });
    if (d.dueAt <= ctx.now) return ask('due', { ...d, dueAt: null }, replies.dueInPast(), { quickReplies: DUE_CHOICES });
    if (d.forSelf) return commit(user, d, ctx);
    const when = describeTime(d.dueAt, { now: ctx.now, tz: ctx.tz });
    return ask('confirm', d, replies.confirmAssign(friendLabel(friend), taskWords({ text: d.taskText, speech: d.taskSpeech }), when), {
      quickReplies: YES_NO,
    });
  }

  function commit(user, d, ctx) {
    const toUserId = d.forSelf ? user.id : d.friendId;
    if (!d.forSelf && !store.areFriends(user.id, toUserId)) return say(replies.noFriends());
    const { task, reminderTimes } = tasks.assign({
      fromUserId: user.id,
      toUserId,
      text: d.taskText,
      speech: d.taskSpeech || d.taskText,
      dueAt: d.dueAt,
      transcript: d.transcript,
      now: ctx.now,
    });
    const times = reminderTimes.map((t) => describeTime(t, { now: ctx.now, tz: ctx.tz }));
    if (d.forSelf) {
      const when = describeTime(task.due_at, { now: ctx.now, tz: ctx.tz });
      return say(replies.selfAssigned(taskWords(task), when, times), { taskId: task.id });
    }
    const friend = ctx.friends.find((f) => f.id === toUserId);
    return say(replies.assigned(friendLabel(friend), times), { taskId: task.id });
  }

  function listMine(ctx) {
    if (!ctx.pending.length) return say(replies.myTasksNone());
    return say(
      replies.myTasks(
        ctx.pending.map((t) => ({
          fromLabel: t.fromLabel,
          task: taskWords(t),
          when: describeTime(t.due_at, { now: ctx.now, tz: ctx.tz }),
        })),
      ),
    );
  }

  function listAssigned(user, it, ctx) {
    let list = store.tasksAssignedBy(user.id, ctx.now - RECENT_DONE_MS);
    if (it.friendId || it.friendName) {
      let ids = it.friendId ? [it.friendId] : [];
      if (!ids.length) {
        const m = matchFriend(it.friendName, ctx.friends);
        if (m.status === 'found') ids = [m.friend.id];
        else if (m.status === 'ambiguous') ids = m.candidates.map((c) => c.id);
      }
      if (ids.length) list = list.filter((t) => ids.includes(t.to_user_id));
    }
    if (!list.length) return say(replies.assignedNone());
    return say(
      replies.assignedList(
        list.slice(0, 9).map((t) => ({
          toLabel: store.labelFor(user.id, t.to_user_id),
          task: taskWords(t),
          done: t.status === 'done',
          when: describeTime(t.due_at, { now: ctx.now, tz: ctx.tz }),
        })),
      ),
    );
  }

  function doComplete(user, taskId, ctx) {
    const r = tasks.complete(taskId, user.id, ctx.now);
    if (!r.ok) return say(replies.myTasksNone());
    const t = r.task;
    const fromLabel = t.from_user_id === user.id ? null : store.labelFor(user.id, t.from_user_id);
    return say(replies.completed(taskWords(t), fromLabel), { taskId });
  }

  function completeTask(user, it, ctx) {
    if (!ctx.pending.length) return say(replies.myTasksNone());
    if (it.taskId && ctx.pending.some((t) => t.id === it.taskId)) return doComplete(user, it.taskId, ctx);
    let candidates = ctx.pending;
    if (it.taskQuery) {
      const ranked = rankTasks(it.taskQuery, ctx.pending);
      if (ranked.length) candidates = ranked;
    }
    if (candidates.length === 1) return doComplete(user, candidates[0].id, ctx);
    const options = candidates.slice(0, 5);
    return ask('which_task', {}, replies.completeWhich(options.map(taskWords)), {
      stateExtra: { options: options.map((t) => t.id), optionLabels: options.map((t) => t.text) },
      quickReplies: options.map((t, i) => ({ label: `${i + 1}) ${t.text}`, say: String(i + 1) })),
    });
  }

  function newCommand(user, it, ctx, text) {
    switch (it.intent) {
      case 'assign_task':
      case 'remind_me': {
        const forSelf = it.intent === 'remind_me';
        return advance(
          user,
          {
            forSelf,
            friendId: forSelf ? null : it.friendId,
            friendName: forSelf ? null : it.friendName,
            taskText: it.taskText,
            taskSpeech: it.taskSpeech || it.taskText,
            dueAt: it.dueAt,
            transcript: text,
          },
          ctx,
        );
      }
      case 'list_my_tasks':
        return listMine(ctx);
      case 'list_assigned':
        return listAssigned(user, it, ctx);
      case 'complete_task':
        return completeTask(user, it, ctx);
      case 'list_friends':
        return ctx.friends.length ? say(replies.friendsList(ctx.friends.map(friendLabel))) : say(replies.noFriends());
      case 'greeting':
        return say(replies.greeting(user.name));
      case 'help':
        return say(replies.help());
      case 'thanks':
        return say(replies.thanks());
      default:
        return say(replies.unknown());
    }
  }

  // Returns null when the utterance is a new command rather than an answer.
  function continueConversation(user, it, ctx) {
    const { awaiting, draft = {}, options = [] } = ctx.state;
    const fresh =
      (it.intent === 'assign_task' && (it.friendId || it.friendName) && it.taskText) ||
      (it.intent === 'remind_me' && it.taskText) ||
      ['list_my_tasks', 'list_assigned', 'list_friends', 'help', 'greeting', 'thanks'].includes(it.intent) ||
      (it.intent === 'complete_task' && awaiting !== 'which_task');
    if (fresh) return null;
    if (it.intent === 'confirm_no') return say(awaiting === 'confirm' ? replies.cancelled() : replies.dropped());

    switch (awaiting) {
      case 'confirm':
        if (it.intent === 'confirm_yes') return commit(user, draft, ctx);
        if (it.dueAt) return advance(user, { ...draft, dueAt: it.dueAt }, ctx);
        return reask(ctx, replies.confirmAgain(), YES_NO);
      case 'due':
        if (it.dueAt) return advance(user, { ...draft, dueAt: it.dueAt }, ctx);
        return reask(ctx, replies.dueUnclear(), DUE_CHOICES);
      case 'friend': {
        const name = it.friendId ? null : it.friendName || it.taskText;
        if (!it.friendId && !name) return reask(ctx, replies.askFriend(), friendChoices(ctx.friends));
        return advance(user, { ...draft, friendId: it.friendId ?? null, friendName: name, dueAt: draft.dueAt ?? it.dueAt }, ctx);
      }
      case 'which_friend': {
        let id = null;
        if (it.choice && options[it.choice - 1]) id = options[it.choice - 1];
        else if (it.friendId && options.includes(it.friendId)) id = it.friendId;
        else {
          const name = it.friendName || it.taskText;
          const m = name ? matchFriend(name, ctx.friends.filter((f) => options.includes(f.id))) : { status: 'none' };
          if (m.status === 'found') id = m.friend.id;
        }
        if (!id) return reask(ctx, replies.pickNumber(), (ctx.state.optionLabels ?? []).map((label, i) => ({ label, say: String(i + 1) })));
        return advance(user, { ...draft, friendId: id }, ctx);
      }
      case 'task': {
        if (!it.taskText) {
          const friend = ctx.friends.find((f) => f.id === draft.friendId);
          return reask(ctx, draft.forSelf ? replies.askTaskSelf() : replies.askTask(friendLabel(friend)));
        }
        return advance(user, { ...draft, taskText: it.taskText, taskSpeech: it.taskSpeech || it.taskText, dueAt: draft.dueAt ?? it.dueAt }, ctx);
      }
      case 'which_task': {
        let id = null;
        if (it.choice && options[it.choice - 1]) id = options[it.choice - 1];
        else if (it.taskId && options.includes(it.taskId)) id = it.taskId;
        else if (it.taskQuery || it.taskText) {
          const ranked = rankTasks(it.taskQuery || it.taskText, ctx.pending.filter((t) => options.includes(t.id)));
          if (ranked.length === 1) id = ranked[0].id;
        }
        if (!id) return reask(ctx, replies.pickNumber(), (ctx.state.optionLabels ?? []).map((label, i) => ({ label: `${i + 1}) ${label}`, say: String(i + 1) })));
        return doComplete(user, id, ctx);
      }
      default:
        return null;
    }
  }

  /**
   * Handles one utterance from `user`.
   * @returns {Promise<{reply:{text:string,speech:string}, expectsReply:boolean, awaiting:string|null,
   *   quickReplies:{label:string,say:string}[], taskId:string|null, understood:{intent:string,source:string}}>}
   */
  async function handle(user, rawText) {
    const now = clock();
    const text = String(rawText ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const friends = store.listFriends(user.id);
    const state = store.getConversation(user.id, now);
    const pending = store.pendingTasksFor(user.id).map((t) => ({
      ...t,
      fromLabel: t.from_user_id === user.id ? null : store.labelFor(user.id, t.from_user_id),
    }));
    const ctx = {
      now,
      tz: user.timezone,
      userName: user.name,
      friends,
      pending,
      myTasks: pending.map((t) => ({ id: t.id, text: t.text, fromLabel: t.fromLabel })),
      state,
      awaiting: state?.awaiting ?? null,
      lastQuestion: state?.question ?? null,
      options: state?.optionLabels ?? null,
    };
    const it = await brain.understand(text, ctx);
    const out = (state && continueConversation(user, it, ctx)) || newCommand(user, it, ctx, text);
    if (out.state) store.setConversation(user.id, { ...out.state, question: out.reply.text }, now + STATE_TTL_MS);
    else store.clearConversation(user.id);
    return {
      reply: out.reply,
      expectsReply: Boolean(out.state),
      awaiting: out.state?.awaiting ?? null,
      quickReplies: out.quickReplies ?? [],
      taskId: out.taskId ?? null,
      understood: { intent: it.intent, source: it.source },
    };
  }

  return { handle };
}
