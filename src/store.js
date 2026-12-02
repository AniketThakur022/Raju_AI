// SQLite storage (Node's built-in node:sqlite, no native add-ons).
// All SQL lives here; the rest of the app calls these functions.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  friend_code TEXT NOT NULL UNIQUE,
  timezone TEXT NOT NULL,
  voice_lang TEXT NOT NULL DEFAULT 'hi-IN',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS friendships (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nickname TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  speech TEXT,
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'cancelled')),
  transcript TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS tasks_to ON tasks (to_user_id, status, due_at);
CREATE INDEX IF NOT EXISTS tasks_from ON tasks (from_user_id, status, due_at);
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  is_last INTEGER NOT NULL DEFAULT 0,
  send_at INTEGER NOT NULL,
  sent_at INTEGER,
  cancelled_at INTEGER
);
CREATE INDEX IF NOT EXISTS reminders_pending ON reminders (send_at) WHERE sent_at IS NULL AND cancelled_at IS NULL;
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  other_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  heard_at INTEGER
);
CREATE INDEX IF NOT EXISTS messages_user ON messages (user_id, heard_at, id);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

// No 0/O, 1/I/L: easy to read out and type.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function newId(prefix) {
  return `${prefix}${randomBytes(9).toString('base64url')}`;
}

export function newFriendCode() {
  const bytes = randomBytes(8);
  let code = '';
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

const plain = (row) => (row ? { ...row } : null);

export function openStore(path = ':memory:') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const cache = new Map();
  const st = (sql) => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  const get = (sql, ...p) => plain(st(sql).get(...p));
  const all = (sql, ...p) => st(sql).all(...p).map(plain);
  const run = (sql, ...p) => st(sql).run(...p);

  let depth = 0;
  function tx(fn) {
    if (depth > 0) return fn();
    depth++;
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      depth--;
    }
  }

  return {
    db,
    tx,
    close: () => db.close(),

    // --- users & auth ---------------------------------------------------
    createUser({ name, timezone, voiceLang = 'hi-IN', now }) {
      const id = newId('u_');
      const token = randomBytes(32).toString('base64url');
      tx(() => {
        let code;
        do code = newFriendCode();
        while (get('SELECT 1 AS x FROM users WHERE friend_code = ?', code));
        run('INSERT INTO users (id, name, friend_code, timezone, voice_lang, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          id, name, code, timezone, voiceLang, now);
        run('INSERT INTO auth_tokens (token_hash, user_id, created_at) VALUES (?, ?, ?)', hashToken(token), id, now);
      });
      return { user: this.getUser(id), token };
    },
    getUser: (id) => get('SELECT * FROM users WHERE id = ?', id),
    userByToken: (token) =>
      get('SELECT u.* FROM auth_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?', hashToken(token)),
    userByFriendCode: (code) => get('SELECT * FROM users WHERE friend_code = ?', code),
    updateUser(id, { name, timezone, voiceLang }) {
      if (name !== undefined) run('UPDATE users SET name = ? WHERE id = ?', name, id);
      if (timezone !== undefined) run('UPDATE users SET timezone = ? WHERE id = ?', timezone, id);
      if (voiceLang !== undefined) run('UPDATE users SET voice_lang = ? WHERE id = ?', voiceLang, id);
      return this.getUser(id);
    },

    // --- friends ---------------------------------------------------------
    connectFriends(a, b, now) {
      tx(() => {
        run('INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)', a, b, now);
        run('INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)', b, a, now);
      });
    },
    areFriends: (a, b) => Boolean(get('SELECT 1 AS x FROM friendships WHERE user_id = ? AND friend_id = ?', a, b)),
    listFriends: (userId) =>
      all(
        `SELECT u.id, u.name, f.nickname FROM friendships f JOIN users u ON u.id = f.friend_id
         WHERE f.user_id = ? ORDER BY COALESCE(f.nickname, u.name) COLLATE NOCASE`,
        userId,
      ),
    setNickname: (userId, friendId, nickname) =>
      run('UPDATE friendships SET nickname = ? WHERE user_id = ? AND friend_id = ?', nickname, userId, friendId).changes > 0,
    removeFriend(userId, friendId) {
      tx(() => {
        run('DELETE FROM friendships WHERE user_id = ? AND friend_id = ?', userId, friendId);
        run('DELETE FROM friendships WHERE user_id = ? AND friend_id = ?', friendId, userId);
      });
    },
    /** How `viewerId` refers to `otherId`: their nickname for them, else the name. */
    labelFor(viewerId, otherId) {
      const row = get(
        `SELECT u.name, f.nickname FROM users u
         LEFT JOIN friendships f ON f.user_id = ? AND f.friend_id = u.id WHERE u.id = ?`,
        viewerId, otherId,
      );
      return row ? row.nickname || row.name : '';
    },

    // --- tasks & reminders -------------------------------------------------
    insertTask(t) {
      run(
        `INSERT INTO tasks (id, from_user_id, to_user_id, text, speech, due_at, status, transcript, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        t.id, t.fromUserId, t.toUserId, t.text, t.speech ?? null, t.dueAt, t.transcript ?? null, t.createdAt,
      );
    },
    getTask: (id) => get('SELECT * FROM tasks WHERE id = ?', id),
    pendingTasksFor: (userId) =>
      all("SELECT * FROM tasks WHERE to_user_id = ? AND status = 'pending' ORDER BY due_at", userId),
    tasksAssignedBy: (userId, since) =>
      all(
        `SELECT * FROM tasks WHERE from_user_id = ? AND to_user_id != from_user_id
         AND (status = 'pending' OR (status = 'done' AND completed_at >= ?)) ORDER BY status DESC, due_at`,
        userId, since,
      ),
    setTaskStatus: (id, status, now) =>
      run("UPDATE tasks SET status = ?, completed_at = ? WHERE id = ? AND status = 'pending'", status, now, id).changes > 0,
    insertReminder: ({ taskId, seq, isLast, sendAt }) =>
      run('INSERT INTO reminders (task_id, seq, is_last, send_at) VALUES (?, ?, ?, ?)', taskId, seq, isLast ? 1 : 0, sendAt),
    remindersFor: (taskId) => all('SELECT * FROM reminders WHERE task_id = ? ORDER BY seq', taskId),
    dueReminders: (now, limit = 100) =>
      all(
        'SELECT * FROM reminders WHERE sent_at IS NULL AND cancelled_at IS NULL AND send_at <= ? ORDER BY send_at LIMIT ?',
        now, limit,
      ),
    markReminderSent: (id, now) =>
      run('UPDATE reminders SET sent_at = ? WHERE id = ? AND sent_at IS NULL AND cancelled_at IS NULL', now, id).changes > 0,
    cancelReminder: (id, now) => run('UPDATE reminders SET cancelled_at = ? WHERE id = ? AND sent_at IS NULL', now, id),
    cancelRemindersForTask: (taskId, now) =>
      run('UPDATE reminders SET cancelled_at = ? WHERE task_id = ? AND sent_at IS NULL AND cancelled_at IS NULL', now, taskId),

    // --- inbox messages ------------------------------------------------------
    insertMessage({ userId, kind, taskId = null, otherUserId = null, data = {}, now }) {
      const r = run(
        'INSERT INTO messages (user_id, kind, task_id, other_user_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        userId, kind, taskId, otherUserId, JSON.stringify(data), now,
      );
      return Number(r.lastInsertRowid);
    },
    getMessage: (id) => get('SELECT * FROM messages WHERE id = ?', id),
    unheardMessages: (userId) =>
      all('SELECT * FROM messages WHERE user_id = ? AND heard_at IS NULL ORDER BY id LIMIT 50', userId),
    recentMessages: (userId, limit = 30) =>
      all('SELECT * FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit),
    markHeard(userId, ids, now) {
      let n = 0;
      tx(() => {
        for (const id of ids) {
          n += run('UPDATE messages SET heard_at = ? WHERE id = ? AND user_id = ? AND heard_at IS NULL', now, id, userId).changes;
        }
      });
      return n;
    },

    // --- push subscriptions --------------------------------------------------
    saveSubscription({ userId, endpoint, p256dh, auth, now }) {
      run(
        `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
        endpoint, userId, p256dh, auth, now,
      );
    },
    subscriptionsFor: (userId) => all('SELECT * FROM push_subscriptions WHERE user_id = ?', userId),
    deleteSubscription: (endpoint, userId = null) =>
      userId
        ? run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', endpoint, userId)
        : run('DELETE FROM push_subscriptions WHERE endpoint = ?', endpoint),

    // --- conversation state (follow-up questions) ------------------------------
    getConversation(userId, now) {
      const row = get('SELECT * FROM conversations WHERE user_id = ?', userId);
      if (!row || row.expires_at <= now) return null;
      return JSON.parse(row.state);
    },
    setConversation: (userId, state, expiresAt) =>
      run(
        `INSERT INTO conversations (user_id, state, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET state = excluded.state, expires_at = excluded.expires_at`,
        userId, JSON.stringify(state), expiresAt,
      ),
    clearConversation: (userId) => run('DELETE FROM conversations WHERE user_id = ?', userId),

    // --- meta ----------------------------------------------------------------
    getMeta: (key) => get('SELECT value FROM meta WHERE key = ?', key)?.value ?? null,
    setMeta: (key, value) =>
      run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value),
  };
}
