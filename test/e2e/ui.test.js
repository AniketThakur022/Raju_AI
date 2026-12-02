// Browser test of the web app with two phones (Ravi and Rahul).
//
// Headless Chromium has no microphone and no Google speech service, so the
// page gets a scripted SpeechRecognition (it "hears" queued sentences) and a
// speechSynthesis that records what Raju says. This checks the app's voice
// wiring end to end; it does not test real speech recognition quality.
//
// Needs Playwright with Chromium (not a project dependency). Skips otherwise.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { buildRaju } from '../../src/server.js';
import { openStore } from '../../src/store.js';
import { loadConfig } from '../../src/config.js';

const require = createRequire(import.meta.url);
let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch {
  /* skipped below */
}

const SCREENSHOT_DIR = process.env.RAJU_SCREENSHOT_DIR || null;
const silent = { info() {}, warn() {}, error() {} };

const FAKE_SPEECH = () => {
  window.__utterances = [];
  window.__spoken = [];
  window.__heardLangs = [];
  class FakeRecognition {
    constructor() {
      this.lang = '';
    }
    start() {
      const text = window.__utterances.shift();
      window.__heardLangs.push(this.lang);
      setTimeout(() => {
        if (text === undefined) {
          this.onerror?.({ error: 'no-speech' });
          this.onend?.();
          return;
        }
        const alt = { transcript: text, confidence: 0.9 };
        const result = Object.assign([alt], { isFinal: true });
        this.onresult?.({ resultIndex: 0, results: [result] });
        this.onend?.();
      }, 30);
    }
    stop() {}
    abort() {}
  }
  window.SpeechRecognition = FakeRecognition;
  window.webkitSpeechRecognition = FakeRecognition;
  const synth = {
    speaking: false,
    getVoices: () => [{ name: 'Google हिन्दी', lang: 'hi-IN', localService: false }],
    addEventListener() {},
    removeEventListener() {},
    cancel() {
      this.speaking = false;
    },
    speak(u) {
      window.__spoken.push({ text: u.text, lang: u.lang, voice: u.voice?.name ?? null });
      this.speaking = true;
      setTimeout(() => {
        this.speaking = false;
        u.onend?.();
      }, 5);
    },
  };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
};

let browser;
let server;
let base;
let raju;
const pushes = [];

before(async () => {
  if (!chromium) return;
  raju = buildRaju({ ...loadConfig({}), databasePath: ':memory:' }, {
    store: openStore(':memory:'),
    claude: null,
    logger: silent,
    sendNotification: async (sub, payload) => {
      pushes.push(JSON.parse(payload));
      return { statusCode: 201 };
    },
  });
  server = raju.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
  raju?.store.close();
});

async function phone(name) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: SCREENSHOT_DIR ? 2 : 1,
    isMobile: true,
    hasTouch: true,
    locale: 'hi-IN',
    timezoneId: 'Asia/Kolkata',
  });
  await context.addInitScript(FAKE_SPEECH);
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (err) => page.errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') page.errors.push(msg.text());
  });
  page.shot = async (file) => {
    if (!SCREENSHOT_DIR) return;
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await page.waitForTimeout(800); // let smooth scrolling finish
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-${file}.png`) });
  };
  return page;
}

const lastRaju = (page) => page.locator('.bubble.raju').last();
const spoken = (page) => page.evaluate(() => window.__spoken.map((s) => s.text));

test('two friends: invite, assign by voice, hear it, mark done', { skip: !chromium && 'Playwright not installed' }, async () => {
  // --- Ravi signs up by typing his name.
  const ravi = await phone('ravi');
  await ravi.goto(base);
  await ravi.locator('#onboarding').waitFor();
  await ravi.shot('1-onboarding');
  await ravi.fill('#name-input', 'Ravi');
  await ravi.click('#signup-form button[type=submit]');
  await ravi.locator('#home').waitFor();
  await assert.doesNotReject(lastRaju(ravi).waitFor());
  assert.match(await lastRaju(ravi).textContent(), /Namaste Ravi! Main Raju hoon\./);
  assert.match((await spoken(ravi)).join(' '), /नमस्ते Ravi! मैं राजू हूँ।/);
  const code = await ravi.evaluate(async () => {
    const res = await fetch('/api/me', { headers: { authorization: `Bearer ${localStorage.getItem('raju.token')}` } });
    return (await res.json()).user.friendCode;
  });

  // --- Rahul opens Ravi's invite link and says his name.
  const rahul = await phone('rahul');
  await rahul.goto(`${base}/?join=${code}`);
  await rahul.locator('#invite-banner').waitFor();
  assert.match(await rahul.textContent('#invite-banner'), /Ravi ne aapko Raju par bulaya hai/);
  await rahul.evaluate(() => window.__utterances.push('मेरा नाम राहुल है'));
  await rahul.click('#name-mic');
  await rahul.waitForFunction(() => document.querySelector('#name-input').value === 'राहुल');
  await rahul.click('#signup-form button[type=submit]');
  await rahul.locator('#home').waitFor();
  assert.match(await lastRaju(rahul).textContent(), /Aap Ravi se jud gaye ho/);

  // --- Ravi speaks the command; Raju asks to confirm and keeps listening; Ravi says "हाँ".
  await ravi.reload();
  await ravi.locator('#home').waitFor();
  await ravi.locator('.inbox').first().waitFor();
  assert.match(await ravi.locator('.inbox').first().textContent(), /राहुल aapse Raju par jud gaye/);
  await ravi.evaluate(() => {
    window.__spoken.length = 0;
    window.__utterances.push('हे राजू, राहुल को बोलो कि कल शाम पाँच बजे तक प्रोजेक्ट पूरा करे', 'हाँ');
  });
  await ravi.click('#mic');
  await ravi.waitForFunction(() => [...document.querySelectorAll('.bubble.raju')].some((b) => b.textContent.includes('Ho gaya! Maine')));
  const bubbles = await ravi.locator('.bubble').allTextContents();
  assert.ok(bubbles.some((b) => b.includes('हे राजू, राहुल को बोलो कि कल शाम पाँच बजे तक प्रोजेक्ट पूरा करे')));
  assert.ok(bubbles.some((b) => b.includes('राहुल ko bolun: "प्रोजेक्ट पूरा करे" — kal shaam 5 baje tak? Haan ya na?')));
  assert.ok(bubbles.some((b) => /^AapहाँRaju/.test(b) || b.endsWith('हाँ')), 'the follow-up answer was heard without pressing the mic again');
  assert.match(await lastRaju(ravi).textContent(), /Ho gaya! Maine राहुल ko bata diya\. Main unhe 2 baar yaad dilaunga:/);
  const raviSaid = (await spoken(ravi)).join(' ');
  assert.match(raviSaid, /राहुल को बोलूँ: प्रोजेक्ट पूरा करे, कल शाम पाँच बजे तक\? हाँ या ना\?/);
  assert.deepEqual(await ravi.evaluate(() => [...new Set(window.__heardLangs)]), ['hi-IN']);
  await ravi.shot('2-assigned');

  // --- Rahul's phone: the task is waiting; he listens to it and marks it done.
  await rahul.reload();
  await rahul.locator('.inbox').first().waitFor();
  const card = rahul.locator('.inbox', { hasText: 'Ravi ne kaam diya' });
  assert.match(await card.textContent(), /Ravi ne aapko kaam diya hai: "प्रोजेक्ट पूरा करे" — kal shaam 5 baje tak\./);
  assert.match(await rahul.textContent('#banners'), /Aapke liye 1 nayi baat hai\./);
  assert.equal(await rahul.textContent('#task-count'), '1');
  await rahul.shot('3-task-received');
  await rahul.evaluate(() => {
    window.__spoken.length = 0;
  });
  await card.getByRole('button', { name: '🔊 Suno' }).click();
  await rahul.waitForFunction(() => window.__spoken.length > 0);
  assert.match((await spoken(rahul)).join(' '), /Ravi ने आपको काम दिया है: प्रोजेक्ट पूरा करे, कल शाम पाँच बजे तक।/);
  await card.getByRole('button', { name: 'Ho gaya ✓' }).click();
  await rahul.waitForFunction(() => document.querySelector('.bubble.raju:last-of-type')?.textContent.includes('Shabaash'));
  assert.match(await lastRaju(rahul).textContent(), /Shabaash! "प्रोजेक्ट पूरा करे" ho gaya\. Maine Ravi ko bata diya\./);
  assert.equal(await rahul.locator('.inbox.done').count(), 1);
  assert.equal(await rahul.locator('#listen-all').count(), 0, 'the "nayi baat" banner goes away once heard');
  await rahul.shot('4-done');

  // --- Ravi hears back, and checks his list by typing.
  await ravi.reload();
  await ravi.locator('.inbox', { hasText: 'kar diya' }).waitFor();
  assert.match(await ravi.locator('.inbox', { hasText: 'kar diya' }).textContent(), /राहुल ne "प्रोजेक्ट पूरा करे" kar diya! ✓/);
  await ravi.click('#keyboard-toggle');
  await ravi.fill('#type-input', 'maine kya kaam diye hain');
  await ravi.click('#type-form button[type=submit]');
  await ravi.waitForFunction(() => document.querySelector('.bubble.raju:last-of-type')?.textContent.includes('Aapke diye kaam'));
  assert.match(await lastRaju(ravi).textContent(), /राहुल: प्रोजेक्ट पूरा करे — ho gaya ✓/);

  await ravi.click('#open-tasks');
  await ravi.click('#tab-assigned');
  await ravi.locator('#task-list .item.done').waitFor();
  assert.match(await ravi.textContent('#task-list'), /राहुल: प्रोजेक्ट पूरा करे/);
  await ravi.shot('5-tasks-sheet');
  await ravi.click('#tasks-sheet [data-close]');

  await ravi.click('#open-friends');
  await ravi.locator('#friend-list .item').waitFor();
  assert.equal(await ravi.textContent('#my-code'), code.replace(/(.{4})(.{4})/, '$1 $2'));
  await ravi.shot('6-friends-sheet');

  // Neither phone turned on notifications here, so nothing was pushed; the
  // inbox carried every message. (Push delivery is covered in push.test.js.)
  assert.equal(pushes.length, 0, `unexpected pushes: ${pushes.map((p) => p.body)}`);

  for (const page of [ravi, rahul]) assert.deepEqual(page.errors, [], 'no JavaScript or CSP errors in the page');
});

test('service worker and manifest make the app installable', { skip: !chromium && 'Playwright not installed' }, async () => {
  const page = await phone('install');
  await page.goto(base);
  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return Boolean(reg.active);
  });
  assert.equal(sw, true);
  const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
  assert.equal(manifest.display, 'standalone');
  assert.deepEqual(manifest.icons.map((i) => i.sizes), ['192x192', '512x512', '512x512']);
  for (const icon of manifest.icons) assert.equal((await fetch(base + icon.src)).status, 200);
  assert.deepEqual(page.errors, []);
});
