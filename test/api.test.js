// End-to-end tests of the HTTP API with two (and three) users.
// Uses an in-memory database, a controllable clock, and a fake push
// service that records what would be sent to each phone.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { buildRaju } from '../src/server.js';
import { openStore } from '../src/store.js';
import { loadConfig } from '../src/config.js';
import { zonedToEpoch, zonedParts } from '../src/brain/timeparse.js';

const tz = 'Asia/Kolkata';
let now = zonedToEpoch({ year: 2026, month: 12, day: 2, hour: 11, minute: 30 }, tz); // Wed 11:30 IST
const pushes = [];
let failEndpoint = null;
const silent = { info() {}, warn() {}, error() {} };

let server;
let base;
let raju;

before(async () => {
  const config = { ...loadConfig({}), databasePath: ':memory:' };
  raju = buildRaju(config, {
    store: openStore(':memory:'),
    clock: () => now,
    claude: null,
    logger: silent,
    sendNotification: async (subscription, payload) => {
      if (subscription.endpoint === failEndpoint) {
        const err = new Error('gone');
        err.statusCode = 410;
        throw err;
      }
      pushes.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) });
      return { statusCode: 201 };
    },
  });
  server = raju.app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  raju?.store.close();
});

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const talk = async (token, text) => {
  const r = await call('POST', '/api/talk', { token, body: { text } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const pushesTo = (endpoint) => pushes.filter((p) => p.endpoint === endpoint).map((p) => p.payload);
const flush = () => new Promise((r) => setImmediate(r));
const localHM = (ms) => {
  const p = zonedParts(ms, tz);
  return `${p.day} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};

const users = {};

test('signup, invite link and friend connection', async () => {
  const a = await call('POST', '/api/signup', { body: { name: 'Ravi' } });
  assert.equal(a.status, 201);
  assert.match(a.body.user.friendCode, /^[A-Z2-9]{8}$/);
  users.ravi = a.body;

  const invite = await call('GET', `/api/invite/${a.body.user.friendCode.toLowerCase()}`);
  assert.deepEqual(invite.body, { name: 'Ravi' });

  // Both phones turn on notifications.
  for (const [who, endpoint] of [['ravi', 'https://push.example/ravi']]) {
    const r = await call('POST', '/api/push/subscribe', {
      token: users[who].token,
      body: { subscription: { endpoint, keys: { p256dh: 'BPk1aGVsbG8', auth: 'c2VjcmV0' } } },
    });
    assert.equal(r.status, 201);
  }

  // Rahul installs Raju from Ravi's invite link.
  const r = await call('POST', '/api/signup', { body: { name: 'Rahul Sharma', joinCode: a.body.user.friendCode } });
  assert.equal(r.status, 201);
  assert.equal(r.body.joined.name, 'Ravi');
  users.rahul = r.body;
  await call('POST', '/api/push/subscribe', {
    token: users.rahul.token,
    body: { subscription: { endpoint: 'https://push.example/rahul', keys: { p256dh: 'BPk1aGVsbG8', auth: 'c2VjcmV0' } } },
  });

  const friends = await call('GET', '/api/friends', { token: users.ravi.token });
  assert.deepEqual(friends.body.friends.map((f) => f.name), ['Rahul Sharma']);

  await flush();
  const raviPush = pushesTo('https://push.example/ravi');
  assert.equal(raviPush.length, 1);
  assert.match(raviPush[0].body, /Rahul Sharma aapse Raju par jud gaye/);
});

test('assign a task by voice: confirm, friend is told, two reminders, done, assigner is told', async () => {
  let r = await talk(users.ravi.token, 'Hey Raju, Rahul ko bolo ki kal shaam 5 baje tak project complete kare');
  assert.equal(r.awaiting, 'confirm');
  assert.equal(r.reply.text, 'Rahul Sharma ko bolun: "project complete kare" — kal shaam 5 baje tak? Haan ya na?');
  assert.deepEqual(r.quickReplies.map((q) => q.say), ['haan', 'nahi']);

  r = await talk(users.ravi.token, 'haan');
  assert.equal(r.awaiting, null);
  assert.ok(r.taskId);
  assert.equal(
    r.reply.text,
    'Ho gaya! Maine Rahul Sharma ko bata diya. Main unhe 2 baar yaad dilaunga: kal subah 7 baje aur kal shaam 4 baje.',
  );
  const taskId = r.taskId;

  // Rahul's phone gets the task immediately.
  await flush();
  let rahulPush = pushesTo('https://push.example/rahul');
  assert.equal(rahulPush.length, 1);
  assert.equal(rahulPush[0].title, 'Raju: Ravi ne kaam diya');
  assert.equal(rahulPush[0].body, 'Ravi ne aapko kaam diya hai: "project complete kare" — kal shaam 5 baje tak.');

  // ...and it is waiting in his inbox, with a spoken (Devanagari) version.
  let inbox = await call('GET', '/api/messages', { token: users.rahul.token });
  const assigned = inbox.body.unheard.find((m) => m.kind === 'task_assigned');
  assert.equal(assigned.speech, 'Ravi ने आपको काम दिया है: project complete kare, कल शाम पाँच बजे तक।');
  assert.equal(assigned.canComplete, true);

  // The two reminders are scheduled at 07:00 (moved out of the night) and 16:00 tomorrow.
  const tasks = await call('GET', '/api/tasks', { token: users.rahul.token });
  assert.deepEqual(tasks.body.mine[0].reminders.map((x) => localHM(x.at)), ['3 07:00', '3 16:00']);

  // Nothing is sent before its time.
  assert.equal(await raju.taskService.runDueReminders(now), 0);

  // Next morning, 07:00: first reminder.
  now = zonedToEpoch({ year: 2026, month: 12, day: 3, hour: 7, minute: 0 }, tz);
  assert.equal(await raju.taskService.runDueReminders(now), 1);
  rahulPush = pushesTo('https://push.example/rahul');
  assert.equal(rahulPush.length, 2);
  assert.equal(rahulPush[1].body, 'Yaad dila raha hoon: Ravi ka kaam "project complete kare" — aaj shaam 5 baje tak karna hai.');

  // Rahul asks what he has to do, then says it's done.
  r = await talk(users.rahul.token, 'mere kaam batao');
  assert.equal(r.reply.text, 'Aapka 1 kaam baaki hai. 1) Ravi: project complete kare — aaj shaam 5 baje tak');

  now += 30 * 60_000;
  r = await talk(users.rahul.token, 'project wala kaam ho gaya');
  assert.equal(r.reply.text, 'Shabaash! "project complete kare" ho gaya. Maine Ravi ko bata diya.');
  assert.equal(r.taskId, taskId);

  await flush();
  const raviPush = pushesTo('https://push.example/ravi');
  assert.equal(raviPush.at(-1).body, 'Rahul Sharma ne "project complete kare" kar diya! ✓');

  // The second reminder is cancelled because the task is done.
  now = zonedToEpoch({ year: 2026, month: 12, day: 3, hour: 16, minute: 5 }, tz);
  assert.equal(await raju.taskService.runDueReminders(now), 0);
  assert.equal(pushesTo('https://push.example/rahul').length, 2);

  // Ravi checks status.
  r = await talk(users.ravi.token, 'maine kya kaam diye hain');
  assert.match(r.reply.text, /Rahul Sharma: project complete kare — ho gaya ✓/);

  // Inbox: mark as heard.
  inbox = await call('GET', '/api/messages', { token: users.rahul.token });
  const ids = inbox.body.unheard.map((m) => m.id);
  assert.ok(ids.length >= 2);
  const heard = await call('POST', '/api/messages/heard', { token: users.rahul.token, body: { ids } });
  assert.equal(heard.body.marked, ids.length);
  inbox = await call('GET', '/api/messages', { token: users.rahul.token });
  assert.equal(inbox.body.unheard.length, 0);
});

test('Raju asks for the deadline when it is missing (Devanagari speech)', async () => {
  now = zonedToEpoch({ year: 2026, month: 12, day: 3, hour: 18, minute: 0 }, tz); // Thu 18:00
  let r = await talk(users.ravi.token, 'राहुल को बोलो कि रिपोर्ट भेज दे');
  assert.equal(r.awaiting, 'due');
  assert.match(r.reply.text, /^Kab tak karna hai\?/);

  r = await talk(users.ravi.token, 'परसों तक');
  assert.equal(r.awaiting, 'confirm');
  assert.equal(r.reply.text, 'Rahul Sharma ko bolun: "रिपोर्ट भेज दे" — parso raat 9 baje tak? Haan ya na?');

  // Change the deadline while confirming.
  r = await talk(users.ravi.token, 'nahi, kal shaam 6 baje tak');
  assert.equal(r.awaiting, 'confirm');
  assert.match(r.reply.text, /kal shaam 6 baje tak\? Haan ya na\?$/);

  r = await talk(users.ravi.token, 'नहीं');
  assert.equal(r.reply.text, 'Theek hai, nahi bheja.');
  const tasks = await call('GET', '/api/tasks', { token: users.rahul.token });
  assert.equal(tasks.body.mine.length, 0, 'a cancelled draft creates no task');
});

test('unknown and ambiguous friends', async () => {
  let r = await talk(users.ravi.token, 'Sohan ko bolo kal tak form bhar de');
  assert.equal(r.awaiting, 'friend');
  assert.match(r.reply.text, /"sohan" naam ka koi dost nahi mila\. Aapke dost hain: Rahul Sharma\. Kisko bolna hai\?/);
  r = await talk(users.ravi.token, 'Rahul');
  assert.equal(r.awaiting, 'confirm');
  r = await talk(users.ravi.token, 'nahi');

  // A second Rahul joins.
  const v = await call('POST', '/api/signup', { body: { name: 'Rahul Verma', joinCode: users.ravi.user.friendCode } });
  users.verma = v.body;
  await call('PATCH', `/api/friends/${v.body.user.id}`, { token: users.ravi.token, body: { nickname: 'Golu' } });

  r = await talk(users.ravi.token, 'Rahul ko bolo kal tak notes bhej de');
  assert.equal(r.awaiting, 'which_friend');
  assert.deepEqual(r.quickReplies.map((q) => q.label), ['Golu (Rahul Verma)', 'Rahul Sharma']);
  r = await talk(users.ravi.token, 'pehla');
  assert.equal(r.awaiting, 'confirm');
  assert.match(r.reply.text, /^Golu ko bolun: "notes bhej de"/);
  r = await talk(users.ravi.token, 'haan bhej do');
  assert.ok(r.taskId);

  // Nickname works directly too, and Verma sees the task from "Ravi".
  const vermaTasks = await call('GET', '/api/tasks', { token: users.verma.token });
  assert.equal(vermaTasks.body.mine[0].fromLabel, 'Ravi');
});

test('reminders for yourself need no confirmation', async () => {
  const r = await talk(users.rahul.token, 'मुझे याद दिलाना कि कल सुबह 10 बजे दवाई लेनी है');
  assert.equal(r.awaiting, null);
  assert.match(r.reply.text, /^Theek hai! "दवाई लेनी है" — kal subah 10 baje tak\. Main aapko 2 baar yaad dilaunga:/);
  const tasks = await call('GET', '/api/tasks', { token: users.rahul.token });
  const self = tasks.body.mine.find((t) => t.self);
  assert.equal(self.reminders.length, 2);
});

test('several pending tasks: "ho gaya" asks which one', async () => {
  // Verma has one task (notes). Give him another one.
  let r = await talk(users.ravi.token, 'Golu ko parso tak assignment submit karne ko bolo');
  assert.equal(r.awaiting, 'confirm');
  await talk(users.ravi.token, 'haan');

  r = await talk(users.verma.token, 'ho gaya');
  assert.equal(r.awaiting, 'which_task');
  assert.equal(r.quickReplies.length, 2);
  r = await talk(users.verma.token, 'doosra');
  assert.match(r.reply.text, /^Shabaash! "assignment submit karna" ho gaya\./);
});

test('assigner can cancel; assignee is told and reminders stop', async () => {
  const r = await talk(users.ravi.token, 'Rahul Sharma ko bolo 3 ghante mein call kare');
  await talk(users.ravi.token, 'haan');
  const mine = await call('GET', '/api/tasks', { token: users.ravi.token });
  const task = mine.body.assigned.find((t) => t.text === 'call kare');
  assert.ok(task, JSON.stringify(r));
  const c = await call('POST', `/api/tasks/${task.id}/cancel`, { token: users.ravi.token });
  assert.equal(c.status, 200);
  assert.equal(c.body.task.status, 'cancelled');
  assert.ok(c.body.task.reminders.every((x) => x.cancelled || x.sent));
  // Rahul cannot cancel Ravi's task, and cannot complete it now.
  assert.equal((await call('POST', `/api/tasks/${task.id}/cancel`, { token: users.rahul.token })).status, 404);
  assert.equal((await call('POST', `/api/tasks/${task.id}/done`, { token: users.rahul.token })).status, 409);
  await flush();
  assert.match(pushesTo('https://push.example/rahul').at(-1).body, /Ravi ne "call kare" wala kaam cancel kar diya/);
});

test('auth, validation and dead push subscriptions', async () => {
  assert.equal((await call('GET', '/api/me')).status, 401);
  assert.equal((await call('GET', '/api/me', { token: 'nope' })).status, 401);
  assert.equal((await call('POST', '/api/signup', { body: { name: '   ' } })).status, 400);
  const bad = await call('POST', '/api/push/subscribe', {
    token: users.rahul.token,
    body: { subscription: { endpoint: 'http://insecure.example/x', keys: { p256dh: 'a', auth: 'b' } } },
  });
  assert.equal(bad.status, 400);
  assert.equal((await call('POST', '/api/friends', { token: users.rahul.token, body: { code: users.rahul.user.friendCode } })).status, 400);
  assert.equal((await call('POST', '/api/friends', { token: users.rahul.token, body: { code: 'ZZZZZZZZ' } })).status, 404);

  // A phone that uninstalled the app: push service answers 410, subscription is removed.
  failEndpoint = 'https://push.example/rahul';
  const result = await call('POST', '/api/push/test', { token: users.rahul.token });
  assert.deepEqual(result.body, { sent: 0, failed: 1 });
  assert.equal(raju.store.subscriptionsFor(users.rahul.user.id).length, 0);
});
