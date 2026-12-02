// Voice in and out, using the browser's built-in speech services.
// - Listening: Web Speech API SpeechRecognition (Chrome on Android sends the
//   audio to Google's recognizer; "hi-IN" handles Hindi/Hinglish).
// - Speaking: speechSynthesis with a Hindi (hi-IN) voice when the phone has one.

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

export const canListen = Boolean(Recognition);
export const canSpeak = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

let active = null;

/**
 * Listens for one utterance.
 * @param {{lang?:string, onInterim?:(text:string)=>void}} opts
 * @returns {Promise<string>} the final transcript ('' if nothing was heard)
 */
export function listen({ lang = 'hi-IN', onInterim } = {}) {
  if (!Recognition) return Promise.reject(new Error('not-supported'));
  stopListening();
  return new Promise((resolve, reject) => {
    const rec = new Recognition();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    let failed = null;
    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      onInterim?.((finalText + ' ' + interim).trim());
    };
    rec.onerror = (event) => {
      // "no-speech" and "aborted" just mean nothing was said.
      if (event.error !== 'no-speech' && event.error !== 'aborted') failed = event.error || 'error';
    };
    rec.onend = () => {
      if (active === rec) active = null;
      if (failed && !finalText) reject(new Error(failed));
      else resolve(finalText.trim());
    };
    active = rec;
    try {
      rec.start();
    } catch (err) {
      active = null;
      reject(err);
    }
  });
}

export function stopListening() {
  if (active) {
    try {
      active.stop();
    } catch {
      /* already stopped */
    }
  }
}

export function isListening() {
  return active !== null;
}

// ---------------------------------------------------------------------------

let voicesReady = null;
function loadVoices() {
  if (!canSpeak) return Promise.resolve([]);
  if (!voicesReady) {
    voicesReady = new Promise((resolve) => {
      const now = speechSynthesis.getVoices();
      if (now.length) return resolve(now);
      const done = () => resolve(speechSynthesis.getVoices());
      speechSynthesis.addEventListener('voiceschanged', done, { once: true });
      setTimeout(done, 1500);
    });
  }
  return voicesReady;
}

function pickVoice(voices, lang) {
  const base = lang.split('-')[0];
  const exact = voices.filter((v) => v.lang?.replace('_', '-').toLowerCase() === lang.toLowerCase());
  const sameLang = voices.filter((v) => v.lang?.toLowerCase().startsWith(base));
  const pool = exact.length ? exact : sameLang;
  return pool.find((v) => /google/i.test(v.name)) ?? pool.find((v) => v.localService) ?? pool[0] ?? null;
}

// Long utterances can get cut off on some Android builds; speak sentence by sentence.
function sentences(text) {
  return text
    .split(/(?<=[।.!?])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Bumped whenever speech is stopped, so a half-finished speak() stops too.
let generation = 0;

/**
 * Speaks text aloud. Resolves when done (or immediately if speech is unavailable).
 * @param {string} text Devanagari or Roman text
 * @param {{lang?:string, rate?:number}} opts
 */
export async function speak(text, { lang = 'hi-IN', rate = 0.95 } = {}) {
  if (!canSpeak || !text) return;
  const mine = ++generation;
  const voices = await loadVoices();
  const voice = pickVoice(voices, lang);
  speechSynthesis.cancel();
  for (const part of sentences(text)) {
    if (mine !== generation) return; // stopped, or something newer is being said
    await new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice?.lang ?? lang;
      if (voice) u.voice = voice;
      u.rate = rate;
      u.onend = resolve;
      u.onerror = resolve;
      speechSynthesis.speak(u);
      // Safety net in case an engine never fires onend; generous so the mic
      // does not open while Raju is still talking.
      setTimeout(resolve, 3000 + part.length * 250);
    });
  }
}

export function stopSpeaking() {
  generation++;
  if (canSpeak) speechSynthesis.cancel();
}

export function isSpeaking() {
  return canSpeak && speechSynthesis.speaking;
}

export async function hasHindiVoice() {
  return Boolean(pickVoice(await loadVoices(), 'hi-IN'));
}
