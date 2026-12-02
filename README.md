# Raju: a Hinglish voice assistant for friends

Raju lets friends in different cities pass tasks to each other by voice, and
then **reminds the friend twice before the deadline**.

> "Hey Raju, Rahul ko bolo ki kal shaam 5 baje tak project complete kare."
>
> Raju: *"Rahul ko bolun: 'project complete kare' — kal shaam 5 baje tak? Haan ya na?"*
>
> "Haan."
>
> Raju: *"Ho gaya! Maine Rahul ko bata diya. Main unhe 2 baar yaad dilaunga: kal subah 7 baje aur kal shaam 4 baje."*

Rahul's phone then shows *"Ravi ne aapko kaam diya hai: 'project complete kare' — kal shaam 5 baje tak."*,
gets two reminders, and when he says **"ho gaya"** (or taps **Ho gaya ✓**) Ravi is told.

Raju is built for **Hinglish first**: it understands Roman script ("kal shaam 5 baje tak")
and Devanagari ("कल शाम पाँच बजे तक"), which is what phone speech recognition returns for
Hindi, and it speaks its answers with a Hindi voice.

## What it does

| You say | Raju |
|---|---|
| "Rahul ko bolo kal tak notes bhej de" | Confirms, then sends the task to Rahul and schedules 2 reminders |
| "Priya se kaho report bhej de 2 ghante mein" | Same, deadline in 2 hours |
| "Golu ko bolo…" | Works with nicknames you give friends |
| "Rahul ko bolo report bhej de" (no deadline) | Asks "Kab tak karna hai?" |
| "nahi, parso tak" (while confirming) | Changes the deadline |
| "Mujhe yaad dilana ki parso bill bharna hai" | Reminder for yourself (no confirmation) |
| "Mere kaam batao" | Reads out your pending tasks |
| "Maine kya kaam diye hain" / "Rahul ne project kiya kya" | Status of tasks you gave |
| "Project wala kaam ho gaya" / "हो गया" | Marks it done and tells whoever gave it |
| "Mere dost kaun hain" | Lists your friends on Raju |

Time words it understands include: *aaj, kal, parso, subah, dopahar, shaam, raat, 5 baje,
saade 5, sava 5, paune 5, dedh/dhai baje, 2 ghante mein, aadhe ghante mein, 3 din mein,
somvar…ravivar, 15 December, 20 tarikh, agle hafte, 6:30 pm*. Only a day ("kal tak") means
21:00 that day; "5 baje" without morning/evening means 5 PM.

### When the reminders go out

* **1st reminder:** halfway between assigning and the deadline.
* **2nd reminder:** shortly before the deadline (10% of the time, at most 1 hour before).
* Reminders that would land between **22:00 and 07:00** (the friend's local time) move to
  07:00, or to 21:30 the evening before, as long as they still come before the deadline.
* Deadlines less than 3 minutes away get no extra reminders.

## How it is built

```
Phone (installable web app, Chrome)              Server (Node.js, one process)
┌──────────────────────────────┐   HTTPS   ┌──────────────────────────────────────┐
│ 🎤 SpeechRecognition (hi-IN)  │ ────────▶ │ /api/talk ─▶ understand (Claude or    │
│ 🔊 speechSynthesis (hi-IN)    │ ◀──────── │              built-in Hinglish rules) │
│ service worker: notifications│           │           ─▶ conversation (asks "Kab   │
└──────────────────────────────┘           │              tak?", confirms, commits) │
           ▲                               │ tasks + reminders ─▶ SQLite            │
           │ Web Push (VAPID)              │ scheduler (every 20 s) ─▶ Web Push     │
           └────────────────────────────── └──────────────────────────────────────┘
```

* **Voice in/out** uses the browser's built-in speech services, so it costs nothing extra.
  On Android, Chrome sends the audio to Google's speech recognizer.
* **Understanding**: with `ANTHROPIC_API_KEY` set, each utterance goes to Claude, which
  returns structured JSON (intent, friend, task, deadline). Without a key, or if a Claude
  call fails, Raju uses its built-in rule-based Hinglish parser. Raju's replies always come
  from fixed templates (`src/brain/replies.js`), so it never claims to have done something
  it did not do.
* **Friends** connect through an invite link (`/?join=CODE`) that you share on WhatsApp.
  Only friends can send each other tasks.
* **Every message is stored first** (inbox), then pushed. If a phone misses a notification,
  the message is still waiting in the app.
* **Accounts** are tied to the phone: signing up only asks your name and stores a random
  token in the browser. There is no phone-number/OTP login yet (see limitations).

```
src/
  server.js        entry point, wires everything (buildRaju is reused by tests)
  app.js           HTTP API + static files, security headers, rate limits
  assistant.js     conversation logic (follow-up questions, confirm, commit)
  tasks.js         assign / complete / cancel, sends due reminders
  reminders.js     when the 2 reminders go out (quiet hours)
  push.js          Web Push (VAPID keys are generated once and kept in the DB)
  messages.js      renders inbox messages for the reader ("kal" stays correct)
  store.js         SQLite schema and queries (node:sqlite, no native add-ons)
  brain/
    rules.js       rule-based Hinglish intent parser
    timeparse.js   Hinglish deadlines ↔ dates, time-zone aware
    text.js        normalisation, Devanagari→Roman, fuzzy friend-name matching
    claude.js      Claude structured-output interpreter
    replies.js     everything Raju says (Roman text + Devanagari speech)
public/            the installable web app (index.html, app.js, voice.js, sw.js, …)
test/              unit, API and browser tests
```

## Run it on your computer

Requirements: **Node.js 22.23 or newer** (it uses the built-in `node:sqlite`; tested on 22.23.5).

```bash
npm install
```

```bash
npm start
```

Open <http://localhost:3000> in Chrome. On a computer you can talk to Raju with the laptop
mic, or type with the keyboard button.

### Try it on phones

Phones need **HTTPS** for the microphone, the service worker and notifications
(`http://localhost` is the only exception). Either deploy it (below) or put a tunnel in front
of your local server, for example [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
or ngrok, and open the `https://` address on each phone in **Chrome**. Then:

1. Enter your name (or tap the mic and say "Mera naam … hai").
2. Tap **Notifications chalu karo**, otherwise Raju cannot remind you.
3. Open **Dost → Invite bhejo** and send the link to friends on WhatsApp. When they open it
   and enter their name, you are connected.
4. In Chrome's menu choose **Install app / Add to Home screen** so Raju opens like an app.

## Configuration

All settings are environment variables (see `.env.example`):

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `./data/raju.db` | SQLite file. Must be on a persistent disk. |
| `ANTHROPIC_API_KEY` | unset | Turns on Claude-based understanding |
| `RAJU_CLAUDE_MODEL` | `claude-opus-5-5` | Claude model for understanding commands |
| `RAJU_USE_CLAUDE` | auto | `false` forces the built-in rules even with a key |
| `VAPID_SUBJECT` | placeholder | **Set this** to `mailto:you@yourdomain` or your site URL (push services require a contact) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated | Optional fixed push keys. Changing them breaks existing notification subscriptions. |
| `RAJU_TIMEZONE` | `Asia/Kolkata` | Default time zone (each phone also sends its own) |
| `TRUST_PROXY` | `false` | `true` behind nginx/Caddy/a PaaS router, so rate limits see real IPs |
| `PUSH_HTTPS_PROXY` | unset | Only if your server needs an HTTPS proxy to reach the internet |

### About the Claude option

* Each thing you say is one Claude API call (structured output, `effort: "low"` for speed,
  server-side refusal fallback on). Costs depend on the model; `claude-opus-5-5` is the
  default. You can set `RAJU_CLAUDE_MODEL` to a cheaper or faster model, such as `claude-haiku-5-5`.
* What is sent to Anthropic per call: the sentence, the speaker's name, their friends' names
  and nicknames, their pending task texts, Raju's last question and the local time.
  Tell your friends if you turn this on.
* If the key is missing or wrong, or the call fails, Raju falls back to the built-in rules
  and logs why.

## Deploying

Raju needs one **always-on** Node.js process (reminders are sent by the server's
scheduler), a **persistent disk** for the SQLite file, and **HTTPS**. Hosts that put free apps
to sleep when idle will delay reminders until something wakes the app up.

On a small Linux VPS, for example:

```bash
git clone <your repo> raju && cd raju && npm ci --omit=dev
```

```bash
VAPID_SUBJECT=mailto:you@example.com DATABASE_PATH=/var/lib/raju/raju.db TRUST_PROXY=true npm start
```

Run it under a process manager (systemd, pm2) and put an HTTPS reverse proxy in front.
With [Caddy](https://caddyserver.com/) a two-line `Caddyfile` is enough:

```
raju.yourdomain.com {
    reverse_proxy localhost:3000
}
```

Back up the SQLite file (`DATABASE_PATH`) regularly. It holds all users, friendships,
tasks and the push keys.

## Tests

```bash
npm test
```

Runs 33 tests: the Hinglish parser, deadlines and name matching; reminder timing
(including a sweep over 48 hours × 9 deadline lengths); the HTTP API with two or three users,
a controllable clock and a fake push service; a real Web Push round trip; and the Claude
interpreter with a stubbed API client.

```bash
npm run test:e2e
```

Runs a two-phone test in headless Chromium (needs [Playwright](https://playwright.dev/)
with Chromium installed; it is skipped otherwise). The pages get a scripted
`SpeechRecognition` and a recording `speechSynthesis`, because headless Chromium has no
microphone or speech service. Set `RAJU_SCREENSHOT_DIR=/some/dir` to save screenshots.

## Status: what has and has not been verified

Verified by the tests above, in a Linux container:

* The full flow over HTTP: invite → assign by voice text → confirm → friend's inbox and
  push → 2 reminders at the right times → "ho gaya" → assigner told; missing deadlines,
  corrections, unknown/ambiguous friends, nicknames, cancelling, auth and validation.
* Web Push: messages sent with the `web-push` library carry a valid VAPID signature and
  decrypt (RFC 8291) back to the exact payload, checked against a local HTTPS stand-in
  for a push service.
* The web app in headless Chromium: onboarding, invite link, mic → server → reply → spoken
  text, the hands-free follow-up answer, inbox cards, tasks and friends screens, service
  worker, manifest; no JavaScript or Content-Security-Policy errors.

**Not verified yet:**

* **Real phones.** Speech recognition quality for Hinglish, how the phone's Hindi voice sounds,
  and real notification delivery through Google's/Mozilla's/Apple's push services have not
  been tested on a device.
* **The live Claude API.** The Claude code path is tested only with a stubbed client (request
  shape, response handling, refusals and errors). It has not been run against the real API.
* **Production hosting**: not deployed anywhere.

## Known limitations and next steps

* **No always-listening "Hey Raju".** A web app cannot listen in the background. You tap the
  mic (saying "Hey Raju …" at the start is fine; Raju ignores it). An always-on wake word needs a
  native Android app with a wake-word engine.
* **iPhone**: notifications only work after *Share → Add to Home Screen* (iOS 16.4+), and
  speech recognition support in Safari has not been tested.
* **Account = this phone's browser.** Clearing site data or switching phones loses the
  account. Phone-number login (OTP) would fix this but needs an SMS provider.
* **Notifications are text.** Raju speaks a reminder when you open the app and tap **Suno**,
  not while the phone is locked (a web app cannot play speech from a notification).
* **One server, one SQLite file.** That is plenty for friend groups; a large public launch
  would need Postgres and a separate job queue.
* Possible next steps: an "overdue" message to the assigner when the deadline passes,
  custom reminder counts ("teen baar yaad dilana"), group tasks, and a native Android app
  with a "Hey Raju" wake word.
