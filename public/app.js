// Raju web app: voice-first client.

import * as voice from './voice.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const prefs = {
  get token() {
    return localStorage.getItem('raju.token');
  },
  set token(v) {
    if (v) localStorage.setItem('raju.token', v);
    else localStorage.removeItem('raju.token');
  },
  get speakReplies() {
    return localStorage.getItem('raju.speak') !== 'off';
  },
  set speakReplies(v) {
    localStorage.setItem('raju.speak', v ? 'on' : 'off');
  },
};

let me = null;
let vapidKey = null;
let brainMode = 'rules';
let lastInputWasVoice = false;
let busy = false;
let deferredInstall = null;
let friendsCount = null;
const shownMessages = new Set();
const cardsByTask = new Map();

// Small DOM builder. Text is always inserted as text, never as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

async function api(method, path, body) {
  const headers = { 'content-type': 'application/json' };
  if (prefs.token) headers.authorization = `Bearer ${prefs.token}`;
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `http_${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function micError(err) {
  switch (err?.message) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Mic ki permission nahi mili. Browser settings mein Raju ko microphone allow kariye.';
    case 'network':
      return 'Awaaz pehchanne ke liye internet chahiye. Internet check kariye.';
    case 'audio-capture':
      return 'Phone ka mic nahi mila.';
    case 'not-supported':
      return 'Is browser mein awaaz wala feature nahi hai. Android par Chrome mein kholiye, ya likh kar batayiye.';
    default:
      return 'Awaaz sunne mein dikkat hui. Phir se mic dabaiye.';
  }
}

/** "Mera naam Ravi hai" -> "Ravi" */
export function extractName(t) {
  let s = String(t).replace(/[।.!?,]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(?:hi|hello|namaste|नमस्ते)\s+/i, '');
  s = s.replace(/^(?:mera|meraa|my|मेरा)\s+(?:naam|nam|name|नाम)\s+(?:is\s+)?/i, '');
  s = s.replace(/^(?:main|mai|i am|i'm|मैं)\s+/i, '');
  s = s.replace(/\s+(?:hai|hain|he|hoon|hun|hu|है|हूं|हूँ|हु)$/i, '');
  return s.slice(0, 40);
}

function b64ToBytes(b64url) {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// ---------------------------------------------------------------------------
// Speaking

function setMic(mode) {
  const mic = $('mic');
  mic.classList.remove('listening', 'thinking', 'speaking');
  if (mode !== 'idle') mic.classList.add(mode);
  $('mic-label').textContent = { idle: 'Bolo', listening: 'Sun raha…', thinking: 'Soch raha…', speaking: 'Bol raha…' }[mode];
  mic.setAttribute('aria-label', mode === 'listening' ? 'Sunna band karo' : mode === 'speaking' ? 'Chup karo' : 'Bolo');
}

async function sayIt(speech) {
  if (!prefs.speakReplies || !voice.canSpeak || !speech) return;
  setMic('speaking');
  try {
    await voice.speak(speech, { lang: 'hi-IN' });
  } finally {
    if (!voice.isListening()) setMic(busy ? 'thinking' : 'idle');
  }
}

// ---------------------------------------------------------------------------
// Chat

function scrollToEnd(el) {
  el.scrollIntoView({ block: 'end', behavior: 'smooth' });
}

function addBubble(who, text) {
  const chat = $('chat');
  chat.querySelector('.examples')?.remove();
  const el = h('div', { class: `bubble ${who}` }, h('span', { class: 'who' }, who === 'me' ? 'Aap' : 'Raju'), text);
  chat.append(el);
  scrollToEnd(el);
  return el;
}
const addRaju = (reply) => addBubble('raju', reply.text);

function showExamples() {
  const chat = $('chat');
  if (chat.children.length) return;
  chat.append(
    h(
      'p',
      { class: 'examples' },
      'Mic dabaiye aur aise boliye:', h('br'),
      h('strong', {}, '“Rahul ko bolo kal shaam 5 baje tak project complete kare”'), h('br'),
      h('strong', {}, '“Mere kaam batao”'), ' · ', h('strong', {}, '“Project wala kaam ho gaya”'),
    ),
  );
}

function clearQuickReplies() {
  $('quick-replies').replaceChildren();
}

function showQuickReplies(list = []) {
  $('quick-replies').replaceChildren(
    ...list.map((q) =>
      h('button', {
        type: 'button',
        class: 'chip',
        onclick: () => {
          lastInputWasVoice = false;
          voice.stopSpeaking();
          send(q.say, q.label);
        },
      }, q.label),
    ),
  );
}

async function send(text, shownAs = text) {
  if (busy) return;
  busy = true;
  setMic('thinking');
  clearQuickReplies();
  addBubble('me', shownAs);
  let r;
  try {
    r = await api('POST', '/api/talk', { text });
  } catch (err) {
    busy = false;
    setMic('idle');
    if (err.status === 401) return resetAccount();
    addRaju({ text: err.status === 429 ? 'Thoda ruk kar phir boliye.' : 'Server se baat nahi ho paayi. Internet check kariye.' });
    return;
  }
  busy = false;
  addRaju(r.reply);
  showQuickReplies(r.quickReplies);
  if (r.taskId) refreshTaskCount();
  await sayIt(r.reply.speech);
  setMic('idle');
  // Hands-free follow-up: if Raju asked something and the user is talking, listen again.
  if (r.expectsReply && lastInputWasVoice && prefs.speakReplies && voice.canListen) {
    await sleep(300);
    if (!voice.isSpeaking() && !busy && !voice.isListening()) listenAndSend();
  }
}

async function listenAndSend() {
  voice.stopSpeaking();
  setMic('listening');
  const interim = $('interim');
  interim.hidden = false;
  interim.textContent = 'Sun raha hoon… boliye';
  let text = '';
  try {
    text = await voice.listen({
      lang: me?.voiceLang || 'hi-IN',
      onInterim: (t) => {
        interim.textContent = t || 'Sun raha hoon… boliye';
      },
    });
  } catch (err) {
    interim.hidden = true;
    setMic('idle');
    addRaju({ text: micError(err) });
    return;
  }
  interim.hidden = true;
  setMic('idle');
  if (!text) return;
  lastInputWasVoice = true;
  await send(text);
}

function onMicPressed() {
  if (voice.isListening()) {
    voice.stopListening();
    return;
  }
  if (voice.isSpeaking()) {
    voice.stopSpeaking();
    setMic('idle');
    return;
  }
  if (busy) return;
  if (!voice.canListen) {
    openKeyboard();
    addRaju({ text: micError(new Error('not-supported')) });
    return;
  }
  listenAndSend();
}

function openKeyboard() {
  const form = $('type-form');
  form.hidden = false;
  $('keyboard-toggle').setAttribute('aria-expanded', 'true');
  $('type-input').focus();
}

// ---------------------------------------------------------------------------
// Inbox: tasks from friends, reminders, "done" news

function markTaskCardsDone(taskId) {
  for (const card of cardsByTask.get(taskId) ?? []) {
    card.classList.add('done', 'heard');
    card.querySelector('[data-done]')?.remove();
  }
}

// Ids announced by the "N nayi baatein" banner; it goes away once all are heard.
const announced = new Set();

async function markHeard(ids) {
  if (!ids.length) return;
  for (const id of ids) announced.delete(id);
  if (!announced.size) $('listen-all')?.remove();
  try {
    await api('POST', '/api/messages/heard', { ids });
  } catch {
    /* not critical */
  }
}

async function completeFromCard(message) {
  try {
    const r = await api('POST', `/api/tasks/${message.taskId}/done`);
    markTaskCardsDone(message.taskId);
    addRaju(r.reply);
    markHeard((cardsByTask.get(message.taskId) ?? []).map((card) => Number(card.dataset.id)));
    refreshTaskCount();
    await sayIt(r.reply.speech);
  } catch (err) {
    if (err.status === 409) markTaskCardsDone(message.taskId);
    else addRaju({ text: 'Kuch gadbad hui, phir try kariye.' });
  }
}

function addInboxCard(m) {
  shownMessages.add(m.id);
  const card = h('div', { class: `inbox${m.heard ? ' heard' : ''}${m.taskStatus === 'done' ? ' done' : ''}`, 'data-id': m.id });
  card.append(
    h('p', { class: 'title' }, m.title),
    h('p', { class: 'text' }, m.text),
    h(
      'div',
      { class: 'actions' },
      h('button', {
        type: 'button',
        class: 'secondary',
        onclick: () => {
          card.classList.add('heard');
          markHeard([m.id]);
          sayIt(m.speech);
        },
      }, '🔊 Suno'),
      m.canComplete
        ? h('button', { type: 'button', class: 'primary', 'data-done': true, onclick: () => completeFromCard(m) }, 'Ho gaya ✓')
        : null,
    ),
  );
  if (m.taskId) {
    if (!cardsByTask.has(m.taskId)) cardsByTask.set(m.taskId, []);
    cardsByTask.get(m.taskId).push(card);
  }
  $('chat').querySelector('.examples')?.remove();
  $('chat').append(card);
  scrollToEnd(card);
  return card;
}

async function refreshInbox({ announce = false } = {}) {
  let data;
  try {
    data = await api('GET', '/api/messages');
  } catch (err) {
    if (err.status === 401) resetAccount();
    return;
  }
  const fresh = data.unheard.filter((m) => !shownMessages.has(m.id));
  for (const m of fresh) addInboxCard(m);
  if (fresh.length) refreshTaskCount();
  if (announce && data.unheard.length) renderListenAllBanner(data.unheard);
}

function renderListenAllBanner(messages) {
  const n = messages.length;
  announced.clear();
  for (const m of messages) announced.add(m.id);
  const banner = h(
    'div',
    { class: 'banner', id: 'listen-all' },
    h('p', {}, n === 1 ? '🔔 Aapke liye 1 nayi baat hai.' : `🔔 Aapke liye ${n} nayi baatein hain.`),
    h(
      'div',
      { class: 'actions' },
      h('button', {
        type: 'button',
        class: 'primary',
        onclick: async () => {
          banner.remove();
          for (const m of messages) {
            document.querySelector(`.inbox[data-id="${m.id}"]`)?.classList.add('heard');
            await sayIt(m.speech);
          }
          markHeard(messages.map((m) => m.id));
        },
      }, '🔊 Sab suno'),
    ),
  );
  $('listen-all')?.remove();
  $('banners').prepend(banner);
}

async function refreshTaskCount() {
  try {
    const { mine } = await api('GET', '/api/tasks');
    const el = $('task-count');
    el.textContent = String(mine.length);
    el.hidden = mine.length === 0;
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Notifications (Web Push)

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function sameKey(buffer, b64) {
  if (!buffer) return false;
  const a = new Uint8Array(buffer);
  const b = b64ToBytes(b64);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

async function subscribePush() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, vapidKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(vapidKey) });
  await api('POST', '/api/push/subscribe', { subscription: sub.toJSON() });
}

async function enableNotifications() {
  if (!pushSupported()) return 'unsupported';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission;
  await subscribePush();
  return 'granted';
}

function notificationStatusText() {
  if (!pushSupported()) {
    return isIos() && !isStandalone()
      ? 'iPhone par: Share button → "Add to Home Screen" kariye, phir Raju ko home screen se kholiye.'
      : 'Is browser mein notifications nahi chalte. Android par Chrome use kariye.';
  }
  if (Notification.permission === 'granted') return 'Notifications chalu hain ✓';
  if (Notification.permission === 'denied') return 'Notifications band hain. Browser ki site settings mein Raju ke notifications allow kariye.';
  return 'Notifications abhi band hain. Inke bina Raju yaad nahi dila payega.';
}

// ---------------------------------------------------------------------------
// Banners on the home screen

function renderBanners() {
  const box = $('banners');
  for (const el of [...box.children]) if (el.id !== 'listen-all') el.remove();

  if (!voice.canListen) {
    box.append(h('div', { class: 'banner' }, h('p', {}, 'Is browser mein bolne wala feature nahi hai. Android par Chrome mein kholiye. Tab tak likh kar baat kariye.')));
  }
  if (pushSupported() && Notification.permission === 'default') {
    box.append(
      h(
        'div',
        { class: 'banner' },
        h('p', {}, 'Raju aapko aur aapke doston ko yaad dila sake, iske liye notifications chalu kariye.'),
        h('div', { class: 'actions' }, h('button', {
          type: 'button',
          class: 'primary',
          onclick: async () => {
            const result = await enableNotifications().catch(() => 'error');
            addRaju({ text: result === 'granted' ? 'Notifications chalu ho gaye! ✓' : notificationStatusText() });
            renderBanners();
          },
        }, 'Chalu karo')),
      ),
    );
  } else if (!pushSupported() && isIos() && !isStandalone()) {
    box.append(h('div', { class: 'banner' }, h('p', {}, notificationStatusText())));
  }
  if (friendsCount === 0) {
    box.append(
      h(
        'div',
        { class: 'banner' },
        h('p', {}, 'Abhi koi dost nahi juda. Dost ko invite bhejiye, tabhi aap unhe kaam bhej payenge.'),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: openFriends }, 'Dost jodo')),
      ),
    );
  }
  if (deferredInstall) {
    box.append(
      h(
        'div',
        { class: 'banner' },
        h('p', {}, 'Raju ko phone ki home screen par lagaiye, app ki tarah khulega.'),
        h('div', { class: 'actions' }, h('button', {
          type: 'button',
          class: 'secondary',
          onclick: async () => {
            deferredInstall.prompt();
            await deferredInstall.userChoice.catch(() => null);
            deferredInstall = null;
            renderBanners();
          },
        }, 'Install karo')),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Sheets: tasks, friends, settings

let taskTab = 'mine';

async function renderTasks() {
  const list = $('task-list');
  let data;
  try {
    data = await api('GET', '/api/tasks');
  } catch {
    list.replaceChildren(h('li', { class: 'empty' }, 'Load nahi ho paya.'));
    return;
  }
  const items = taskTab === 'mine' ? data.mine : data.assigned;
  if (!items.length) {
    list.replaceChildren(h('li', { class: 'empty' }, taskTab === 'mine' ? 'Koi kaam baaki nahi. 🎉' : 'Aapne abhi koi kaam nahi diya.'));
    return;
  }
  list.replaceChildren(
    ...items.map((t) => {
      const upcoming = t.reminders.filter((r) => !r.sent && !r.cancelled).map((r) => r.when);
      if (taskTab === 'mine') {
        return h(
          'li',
          { class: 'item' },
          h('p', { class: 'main' }, t.text),
          h('p', { class: 'meta' }, `${t.self ? 'Aapka apna kaam' : `${t.fromLabel} ne diya`} · ${t.due.text} tak`),
          upcoming.length ? h('p', { class: 'meta' }, `Yaad dilaunga: ${upcoming.join(', ')}`) : null,
          h('div', { class: 'actions' }, h('button', {
            type: 'button',
            class: 'primary',
            onclick: async () => {
              const r = await api('POST', `/api/tasks/${t.id}/done`).catch(() => null);
              if (r) {
                markTaskCardsDone(t.id);
                addRaju(r.reply);
                sayIt(r.reply.speech);
              }
              renderTasks();
              refreshTaskCount();
            },
          }, 'Ho gaya ✓')),
        );
      }
      const done = t.status === 'done';
      return h(
        'li',
        { class: `item ${t.status}` },
        h('p', { class: 'main' }, `${t.toLabel}: ${t.text}`),
        h('p', { class: 'meta' }, done ? 'Ho gaya ✓' : `Baaki hai · ${t.due.text} tak`),
        !done && upcoming.length ? h('p', { class: 'meta' }, `Yaad dilaunga: ${upcoming.join(', ')}`) : null,
        !done
          ? h('div', { class: 'actions' }, h('button', {
              type: 'button',
              class: 'secondary',
              onclick: async () => {
                if (!confirm(`"${t.text}" wala kaam cancel karein?`)) return;
                await api('POST', `/api/tasks/${t.id}/cancel`).catch(() => null);
                renderTasks();
              },
            }, 'Cancel karo'))
          : null,
      );
    }),
  );
}

function openTasks() {
  renderTasks();
  $('tasks-sheet').showModal();
}

async function renderFriends() {
  $('my-code').textContent = me.friendCode.replace(/(.{4})(.{4})/, '$1 $2');
  let friends = [];
  try {
    ({ friends } = await api('GET', '/api/friends'));
  } catch {
    /* keep empty */
  }
  friendsCount = friends.length;
  const list = $('friend-list');
  if (!friends.length) {
    list.replaceChildren(h('li', { class: 'empty' }, 'Abhi koi dost nahi juda.'));
    return;
  }
  list.replaceChildren(
    ...friends.map((f) => {
      const li = h('li', { class: 'item' });
      const show = () =>
        li.replaceChildren(
          h('p', { class: 'main' }, f.nickname ? `${f.nickname} (${f.name})` : f.name),
          h(
            'div',
            { class: 'actions' },
            h('button', { type: 'button', class: 'secondary', onclick: edit }, 'Nickname rakho'),
            h('button', {
              type: 'button',
              class: 'secondary',
              onclick: async () => {
                if (!confirm(`${f.name} ko doston se hatana hai?`)) return;
                await api('DELETE', `/api/friends/${f.id}`).catch(() => null);
                renderFriends();
              },
            }, 'Hatao'),
          ),
        );
      const edit = () => {
        const input = h('input', { maxlength: 40, placeholder: 'Jaise: Golu, Bhaiya', value: f.nickname ?? '' });
        li.replaceChildren(
          h('p', { class: 'main' }, f.name),
          h('p', { class: 'meta' }, 'Aap inhe kis naam se bulate ho? Raju is naam ko bhi samjhega.'),
          input,
          h(
            'div',
            { class: 'actions' },
            h('button', {
              type: 'button',
              class: 'primary',
              onclick: async () => {
                const nickname = input.value.trim() || null;
                await api('PATCH', `/api/friends/${f.id}`, { nickname }).catch(() => null);
                f.nickname = nickname;
                show();
              },
            }, 'Save'),
            h('button', { type: 'button', class: 'secondary', onclick: show }, 'Rehne do'),
          ),
        );
        input.focus();
      };
      show();
      return li;
    }),
  );
}

function openFriends() {
  $('share-status').hidden = true;
  $('add-friend-status').hidden = true;
  renderFriends();
  $('friends-sheet').showModal();
}

async function shareInvite() {
  const url = `${location.origin}/?join=${me.friendCode}`;
  const text = `${me.name} aapko Raju par bula rahe hain. Raju se hum ek doosre ko kaam bhej sakte hain aur woh yaad dilata hai. Yeh link kholiye: ${url}`;
  const status = $('share-status');
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Raju', text });
      return;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = 'Invite link copy ho gaya. WhatsApp mein paste karke bhejiye.';
  } catch {
    status.textContent = `Yeh link dost ko bhejiye: ${url}`;
  }
  status.hidden = false;
}

async function addFriend(event) {
  event.preventDefault();
  const status = $('add-friend-status');
  const code = $('friend-code').value.trim();
  if (!code) return;
  try {
    const r = await api('POST', '/api/friends', { code });
    status.textContent = r.already ? `${r.friend.name} pehle se aapke dost hain.` : `${r.friend.name} se jud gaye! ✓`;
    $('friend-code').value = '';
    renderFriends().then(renderBanners);
  } catch (err) {
    status.textContent = err.message === 'own_code' ? 'Yeh aapka apna code hai.' : 'Yeh code nahi mila. Ek baar check kariye.';
  }
  status.hidden = false;
}

function openSettings() {
  $('settings-name').value = me.name;
  $('settings-voice').value = me.voiceLang || 'hi-IN';
  $('settings-speak').checked = prefs.speakReplies;
  $('settings-status').hidden = true;
  $('notif-status').textContent = notificationStatusText();
  $('notif-enable').hidden = !pushSupported() || Notification.permission === 'granted';
  $('notif-test').hidden = !pushSupported() || Notification.permission !== 'granted';
  $('brain-note').textContent =
    brainMode === 'claude' ? ' Aapki baat samajhne ke liye Raju Claude AI (Anthropic) ka use karta hai.' : '';
  $('settings-sheet').showModal();
}

async function saveSettings(event) {
  event.preventDefault();
  const status = $('settings-status');
  prefs.speakReplies = $('settings-speak').checked;
  try {
    const r = await api('PATCH', '/api/me', { name: $('settings-name').value.trim(), voiceLang: $('settings-voice').value });
    me = r.user;
    status.textContent = 'Save ho gaya ✓';
  } catch {
    status.textContent = 'Save nahi ho paya.';
  }
  status.hidden = false;
}

// ---------------------------------------------------------------------------
// Start-up

function resetAccount() {
  prefs.token = null;
  location.replace('/');
}

function wireHome() {
  $('mic').addEventListener('click', onMicPressed);
  $('keyboard-toggle').addEventListener('click', () => {
    const form = $('type-form');
    if (form.hidden) openKeyboard();
    else {
      form.hidden = true;
      $('keyboard-toggle').setAttribute('aria-expanded', 'false');
    }
  });
  $('type-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('type-input').value.trim();
    if (!text) return;
    $('type-input').value = '';
    lastInputWasVoice = false;
    send(text);
  });
  $('open-tasks').addEventListener('click', openTasks);
  $('open-friends').addEventListener('click', openFriends);
  $('open-settings').addEventListener('click', openSettings);
  $('tab-mine').addEventListener('click', () => {
    taskTab = 'mine';
    $('tab-mine').setAttribute('aria-selected', 'true');
    $('tab-assigned').setAttribute('aria-selected', 'false');
    renderTasks();
  });
  $('tab-assigned').addEventListener('click', () => {
    taskTab = 'assigned';
    $('tab-mine').setAttribute('aria-selected', 'false');
    $('tab-assigned').setAttribute('aria-selected', 'true');
    renderTasks();
  });
  $('share-invite').addEventListener('click', shareInvite);
  $('add-friend-form').addEventListener('submit', addFriend);
  $('settings-form').addEventListener('submit', saveSettings);
  $('notif-enable').addEventListener('click', async () => {
    const result = await enableNotifications().catch(() => 'error');
    $('notif-status').textContent = result === 'granted' ? 'Notifications chalu hain ✓' : notificationStatusText();
    $('notif-enable').hidden = result === 'granted';
    $('notif-test').hidden = result !== 'granted';
    renderBanners();
  });
  $('notif-test').addEventListener('click', async () => {
    const r = await api('POST', '/api/push/test').catch(() => null);
    $('notif-status').textContent = r?.sent ? 'Test notification bheja ✓' : 'Notification nahi gaya. Notifications dobara chalu kariye.';
  });
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
    });
    dialog.addEventListener('close', () => {
      if (dialog.id === 'friends-sheet') renderBanners();
    });
  }
}

async function startHome({ fresh = false, joined = null } = {}) {
  const r = await api('GET', '/api/me');
  me = r.user;
  vapidKey = r.vapidPublicKey;
  brainMode = r.brain;
  $('onboarding').hidden = true;
  $('home').hidden = false;
  wireHome();

  const params = new URLSearchParams(location.search);
  const joinCode = params.get('join');
  const openMessage = Number(params.get('m')) || null;
  if (joinCode || openMessage) history.replaceState(null, '', '/');

  if (fresh) {
    const hello = {
      text: `Namaste ${me.name}! Main Raju hoon.${joined ? ` Aap ${joined.name} se jud gaye ho.` : ''} Mic dabakar boliye, jaise: "Rahul ko bolo kal shaam 5 baje tak project complete kare".`,
      speech: `नमस्ते ${me.name}! मैं राजू हूँ।${joined ? ` आप ${joined.name} से जुड़ गए हो।` : ''} माइक दबाकर बोलिए।`,
    };
    addRaju(hello);
    sayIt(hello.speech);
  } else {
    showExamples();
  }

  if (joinCode && !fresh) {
    try {
      const j = await api('POST', '/api/friends', { code: joinCode });
      addRaju({ text: j.already ? `${j.friend.name} pehle se aapke dost hain.` : `Aap ${j.friend.name} se jud gaye! Ab unhe kaam bhej sakte ho.` });
    } catch {
      addRaju({ text: 'Invite link sahi nahi tha.' });
    }
  }

  try {
    friendsCount = (await api('GET', '/api/friends')).friends.length;
  } catch {
    friendsCount = null;
  }
  await refreshInbox({ announce: !fresh });
  if (openMessage) {
    const card = document.querySelector(`.inbox[data-id="${openMessage}"]`);
    if (card) {
      scrollToEnd(card);
      card.querySelector('button')?.focus();
    }
  }
  refreshTaskCount();
  renderBanners();
  if (pushSupported() && Notification.permission === 'granted') subscribePush().catch(() => {});

  setInterval(() => {
    if (document.visibilityState === 'visible') refreshInbox();
  }, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshInbox();
  });
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'push' || e.data?.type === 'open') refreshInbox();
  });
}

async function showOnboarding() {
  $('home').hidden = true;
  $('onboarding').hidden = false;
  const join = new URLSearchParams(location.search).get('join');
  if (join) {
    try {
      const r = await api('GET', `/api/invite/${encodeURIComponent(join)}`);
      $('invite-banner').textContent = `${r.name} ne aapko Raju par bulaya hai. Naam batate hi aap unse jud jayenge!`;
      $('invite-banner').hidden = false;
    } catch {
      /* invalid code: just sign up */
    }
  }
  const showError = (msg) => {
    $('signup-error').textContent = msg;
    $('signup-error').hidden = false;
  };
  const nameMic = $('name-mic');
  if (!voice.canListen) nameMic.hidden = true;
  nameMic.addEventListener('click', async () => {
    if (voice.isListening()) return voice.stopListening();
    nameMic.classList.add('listening');
    try {
      const t = await voice.listen({ lang: 'hi-IN', onInterim: (s) => ($('name-input').value = extractName(s)) });
      if (t) $('name-input').value = extractName(t);
    } catch (err) {
      showError(micError(err));
    } finally {
      nameMic.classList.remove('listening');
    }
  });
  $('signup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('name-input').value.trim();
    if (!name) return showError('Pehle apna naam batayiye.');
    const button = e.submitter;
    if (button) button.disabled = true;
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const r = await api('POST', '/api/signup', { name, timezone, joinCode: join || undefined });
      prefs.token = r.token;
      await startHome({ fresh: true, joined: r.joined });
    } catch {
      showError('Kuch gadbad hui. Internet check karke phir try kariye.');
    } finally {
      if (button) button.disabled = false;
    }
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  if (!$('home').hidden) renderBanners();
});

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (!prefs.token) return showOnboarding();
  try {
    await startHome();
  } catch (err) {
    if (err.status === 401) {
      prefs.token = null;
      return showOnboarding();
    }
    $('home').hidden = false;
    addRaju({ text: 'Server se baat nahi ho paayi. Internet check karke app dobara kholiye.' });
  }
}

boot();
