// HTTP API + static web app.

import express from 'express';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { describeTime } from './brain/timeparse.js';
import { replies } from './brain/replies.js';
import { isValidTimeZone } from './config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, '..', 'public');
const VOICE_LANGS = ['hi-IN', 'en-IN'];

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    let e = hits.get(key);
    if (!e || e.reset <= now) {
      e = { count: 0, reset: now + windowMs };
      hits.set(key, e);
    }
    e.count++;
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    return e.count <= max;
  };
}

/** Trims, removes control characters, limits length. Returns null if empty. */
export function cleanText(value, maxLen) {
  if (typeof value !== 'string') return null;
  const s = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  return s || null;
}

const normalizeCode = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function publicUser(u) {
  return { id: u.id, name: u.name, friendCode: u.friend_code, timezone: u.timezone, voiceLang: u.voice_lang };
}

/**
 * @param {object} deps
 * @param {ReturnType<import('./store.js').openStore>} deps.store
 */
export function createApp({ store, assistant, taskService, push, notify, renderMessage, brain, config, clock = () => Date.now() }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', CSP);
    res.set('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    next();
  });
  app.use('/api', express.json({ limit: '32kb' }));

  const limits = {
    signup: rateLimiter({ windowMs: 60 * 60_000, max: 20 }),
    invite: rateLimiter({ windowMs: 60_000, max: 30 }),
    friendAdd: rateLimiter({ windowMs: 60 * 60_000, max: 30 }),
    talk: rateLimiter({ windowMs: 60_000, max: 30 }),
  };
  const tooMany = (res) => res.status(429).json({ error: 'too_many_requests' });

  const notifySafely = (userId, messageId) => {
    Promise.resolve(notify(userId, messageId)).catch(() => {});
  };

  function connectByCode(user, rawCode, now) {
    const other = store.userByFriendCode(normalizeCode(rawCode));
    if (!other) return { error: 'code_not_found' };
    if (other.id === user.id) return { error: 'own_code' };
    const already = store.areFriends(user.id, other.id);
    store.connectFriends(user.id, other.id, now);
    if (!already) {
      const messageId = store.insertMessage({ userId: other.id, kind: 'friend_joined', otherUserId: user.id, now });
      notifySafely(other.id, messageId);
    }
    return { friend: { id: other.id, name: other.name, nickname: null }, already };
  }

  function taskView(t, viewer, now) {
    return {
      id: t.id,
      text: t.text,
      speech: t.speech || t.text,
      status: t.status,
      dueAt: t.due_at,
      due: describeTime(t.due_at, { now, tz: viewer.timezone }),
      self: t.from_user_id === t.to_user_id,
      fromLabel: t.from_user_id === viewer.id ? null : store.labelFor(viewer.id, t.from_user_id),
      toLabel: t.to_user_id === viewer.id ? null : store.labelFor(viewer.id, t.to_user_id),
      reminders: store.remindersFor(t.id).map((r) => ({
        at: r.send_at,
        when: describeTime(r.send_at, { now, tz: viewer.timezone }).text,
        sent: Boolean(r.sent_at),
        cancelled: Boolean(r.cancelled_at),
      })),
    };
  }

  // ---- public routes -------------------------------------------------------
  app.get('/api/health', (req, res) => res.json({ ok: true, brain: brain.mode }));

  app.post('/api/signup', (req, res) => {
    if (!limits.signup(req.ip)) return tooMany(res);
    const name = cleanText(req.body?.name, 40);
    if (!name) return res.status(400).json({ error: 'name_required' });
    const now = clock();
    const timezone = isValidTimeZone(req.body?.timezone) ? req.body.timezone : config.defaultTimezone;
    const voiceLang = VOICE_LANGS.includes(req.body?.voiceLang) ? req.body.voiceLang : 'hi-IN';
    const { user, token } = store.createUser({ name, timezone, voiceLang, now });
    let joined = null;
    if (req.body?.joinCode) {
      const r = connectByCode(user, req.body.joinCode, now);
      if (r.friend) joined = r.friend;
    }
    res.status(201).json({ token, user: publicUser(user), joined });
  });

  app.get('/api/invite/:code', (req, res) => {
    if (!limits.invite(req.ip)) return tooMany(res);
    const other = store.userByFriendCode(normalizeCode(req.params.code));
    if (!other) return res.status(404).json({ error: 'code_not_found' });
    res.json({ name: other.name });
  });

  // ---- authenticated routes --------------------------------------------------
  const api = express.Router();
  api.use((req, res, next) => {
    const m = /^Bearer\s+(\S+)$/.exec(req.get('authorization') ?? '');
    const user = m ? store.userByToken(m[1]) : null;
    if (!user) return res.status(401).json({ error: 'auth_required' });
    req.user = user;
    next();
  });

  api.get('/me', (req, res) => {
    res.json({ user: publicUser(req.user), vapidPublicKey: push.publicKey, brain: brain.mode });
  });

  api.patch('/me', (req, res) => {
    const patch = {};
    if (req.body?.name !== undefined) {
      patch.name = cleanText(req.body.name, 40);
      if (!patch.name) return res.status(400).json({ error: 'name_required' });
    }
    if (req.body?.timezone !== undefined) {
      if (!isValidTimeZone(req.body.timezone)) return res.status(400).json({ error: 'bad_timezone' });
      patch.timezone = req.body.timezone;
    }
    if (req.body?.voiceLang !== undefined) {
      if (!VOICE_LANGS.includes(req.body.voiceLang)) return res.status(400).json({ error: 'bad_voice_lang' });
      patch.voiceLang = req.body.voiceLang;
    }
    res.json({ user: publicUser(store.updateUser(req.user.id, patch)) });
  });

  api.get('/friends', (req, res) => res.json({ friends: store.listFriends(req.user.id) }));

  api.post('/friends', (req, res) => {
    if (!limits.friendAdd(req.user.id)) return tooMany(res);
    const r = connectByCode(req.user, req.body?.code, clock());
    if (r.error) return res.status(r.error === 'own_code' ? 400 : 404).json({ error: r.error });
    const nickname = cleanText(req.body?.nickname, 40);
    if (nickname) store.setNickname(req.user.id, r.friend.id, nickname);
    res.status(r.already ? 200 : 201).json({ friend: { ...r.friend, nickname: nickname ?? null }, already: r.already });
  });

  api.patch('/friends/:id', (req, res) => {
    const nickname = req.body?.nickname === null ? null : cleanText(req.body?.nickname, 40);
    if (!store.setNickname(req.user.id, req.params.id, nickname)) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  });

  api.delete('/friends/:id', (req, res) => {
    if (!store.areFriends(req.user.id, req.params.id)) return res.status(404).json({ error: 'not_found' });
    store.removeFriend(req.user.id, req.params.id);
    res.json({ ok: true });
  });

  api.post('/talk', async (req, res) => {
    if (!limits.talk(req.user.id)) return tooMany(res);
    const text = cleanText(req.body?.text, 500);
    if (!text) return res.status(400).json({ error: 'text_required' });
    res.json(await assistant.handle(req.user, text));
  });

  api.get('/tasks', (req, res) => {
    const now = clock();
    const mine = store.pendingTasksFor(req.user.id).map((t) => taskView(t, req.user, now));
    const assigned = store.tasksAssignedBy(req.user.id, now - 7 * 86_400_000).map((t) => taskView(t, req.user, now));
    res.json({ mine, assigned });
  });

  api.post('/tasks/:id/done', (req, res) => {
    const r = taskService.complete(req.params.id, req.user.id, clock());
    if (!r.ok) return res.status(r.error === 'not_found' ? 404 : 409).json({ error: r.error });
    const t = r.task;
    const fromLabel = t.from_user_id === req.user.id ? null : store.labelFor(req.user.id, t.from_user_id);
    res.json({
      task: taskView(t, req.user, clock()),
      reply: replies.completed({ text: t.text, speech: t.speech || t.text }, fromLabel),
    });
  });

  api.post('/tasks/:id/cancel', (req, res) => {
    const r = taskService.cancel(req.params.id, req.user.id, clock());
    if (!r.ok) return res.status(r.error === 'not_found' ? 404 : 409).json({ error: r.error });
    res.json({ task: taskView(r.task, req.user, clock()) });
  });

  api.get('/messages', (req, res) => {
    const now = clock();
    const render = (m) => renderMessage(m, req.user, now);
    res.json({
      unheard: store.unheardMessages(req.user.id).map(render),
      recent: store.recentMessages(req.user.id, 20).map(render),
    });
  });

  api.post('/messages/heard', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(Number.isInteger).slice(0, 100) : [];
    res.json({ marked: store.markHeard(req.user.id, ids, clock()) });
  });

  api.post('/push/subscribe', (req, res) => {
    const sub = req.body?.subscription;
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
    const p256dh = sub?.keys?.p256dh;
    const auth = sub?.keys?.auth;
    let url;
    try {
      url = new URL(endpoint);
    } catch {
      url = null;
    }
    const b64 = /^[A-Za-z0-9_-]+=*$/;
    if (!url || url.protocol !== 'https:' || endpoint.length > 1000 || !b64.test(p256dh ?? '') || !b64.test(auth ?? '') ||
        p256dh.length > 200 || auth.length > 100) {
      return res.status(400).json({ error: 'bad_subscription' });
    }
    store.saveSubscription({ userId: req.user.id, endpoint, p256dh, auth, now: clock() });
    res.status(201).json({ ok: true });
  });

  api.post('/push/unsubscribe', (req, res) => {
    if (typeof req.body?.endpoint === 'string') store.deleteSubscription(req.body.endpoint, req.user.id);
    res.json({ ok: true });
  });

  api.post('/push/test', async (req, res) => {
    const now = clock();
    const messageId = store.insertMessage({
      userId: req.user.id,
      kind: 'note',
      data: {
        text: 'Notifications chalu hain! Raju aapko aise hi yaad dilayega.',
        speech: 'नोटिफिकेशन चालू हैं! राजू आपको ऐसे ही याद दिलाएगा।',
      },
      now,
    });
    res.json(await notify(req.user.id, messageId));
  });

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  app.use(
    express.static(PUBLIC_DIR, {
      setHeaders(res, filePath) {
        const base = path.basename(filePath);
        if (base === 'sw.js' || base === 'index.html' || base.endsWith('.webmanifest')) res.set('Cache-Control', 'no-cache');
      },
    }),
  );

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_json' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
    console.error('[http]', err?.stack ?? err);
    res.status(500).json({ error: 'server_error' });
  });

  return app;
}
