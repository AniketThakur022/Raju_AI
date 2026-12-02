// Rule-based Hinglish understanding. Works offline and without an API key.
// It recognises the common ways people phrase Raju's core commands, in Roman
// or Devanagari script. The Claude-based parser (claude.js) is used instead
// when an API key is configured; both return the same Interpretation shape.

import { normalize, words, matchFriend } from './text.js';
import { parseDue, removeSpans } from './timeparse.js';

export const INTENTS = [
  'assign_task', 'remind_me', 'list_my_tasks', 'list_assigned', 'complete_task', 'list_friends',
  'confirm_yes', 'confirm_no', 'provide_info', 'greeting', 'help', 'thanks', 'unknown',
];

/** The common result shape for both the rule parser and the Claude parser. */
export function emptyInterpretation(source = 'rules') {
  return {
    intent: 'unknown',
    friendName: null, // name as spoken
    friendId: null, // resolved friend id (Claude may fill this)
    forSelf: false,
    taskText: null, // what has to be done (display text)
    taskSpeech: null, // same, for text-to-speech
    dueAt: null, // epoch ms
    taskId: null, // for complete_task when resolved
    taskQuery: null, // words that identify a task ("project wala")
    choice: null, // 1-based pick from a numbered list
    correction: false, // "nahi, parso tak" while confirming
    source,
  };
}

const WAKE = words([
  'hey raju', 'hi raju', 'hello raju', 'ok raju', 'okay raju', 'oye raju', 'arre raju', 'are raju', 'suno raju',
  'raju ji', 'raju bhai', 'raju',
  'हे राजू', 'हाय राजू', 'हेलो राजू', 'हैलो राजू', 'ओके राजू', 'अरे राजू', 'सुनो राजू', 'राजू जी', 'राजू भाई', 'राजू',
]);
const NAME_FOLLOWERS = words(['ko', 'को', 'se', 'से', 'ne', 'ने', 'ka', 'का', 'ki', 'की', 'ke', 'के']);
const WAKE_RE = new RegExp(`^(?:${WAKE})(?!\\s+(?:${NAME_FOLLOWERS}))\\s*`, 'u');
const POLITE_RE = new RegExp(`\\s*${words(['please', 'plz', 'pls', 'kripya', 'कृपया', 'प्लीज', 'प्लीज़'])}\\s*`, 'gu');
const LEADING_FILLER_RE = new RegExp(`^(?:${words(['zara', 'jara', 'जरा', 'ज़रा', 'achha', 'acha', 'अच्छा', 'suno', 'सुनो', 'ek kaam karo', 'एक काम करो'])})\\s*`, 'u');

export function stripWakeWords(text) {
  let s = text.replace(POLITE_RE, ' ').replace(/\s+/g, ' ').trim();
  for (let k = 0; k < 3; k++) {
    const before = s;
    s = s.replace(WAKE_RE, '').replace(LEADING_FILLER_RE, '').trim();
    if (s === before) break;
  }
  return s;
}

const YES = [
  'haan', 'haa', 'han', 'ha', 'haanji', 'hanji', 'haan ji', 'ji haan', 'ji', 'jee', 'yes', 'yeah', 'yep', 'ok', 'okay', 'okk',
  'theek hai', 'thik hai', 'theek', 'thik', 'sahi hai', 'sahi', 'bilkul', 'bhej do', 'bhejo', 'bhej de', 'bhej', 'send', 'send karo',
  'kar do', 'pakka', 'chalega',
  'हाँ', 'हां', 'हा', 'हाँजी', 'हांजी', 'जी', 'जी हाँ', 'जी हां', 'हाँ जी', 'हां जी', 'ठीक है', 'ठीक', 'सही है', 'सही',
  'बिल्कुल', 'भेज दो', 'भेजो', 'भेज दे', 'भेज', 'कर दो', 'ओके', 'यस', 'पक्का', 'चलेगा',
];
const NO = [
  'nahi', 'nahin', 'nai', 'nhi', 'na', 'no', 'nope', 'mat', 'mat bhejo', 'mat karo', 'cancel', 'cancel karo', 'cancel kar do',
  'rehne do', 'rahne do', 'chhodo', 'chodo', 'galat', 'galat hai', 'wrong', 'stop', 'ruko',
  'नहीं', 'नही', 'ना', 'नो', 'मत', 'मत भेजो', 'मत करो', 'कैंसल', 'कैंसिल', 'रहने दो', 'छोड़ो', 'छोडो', 'गलत', 'गलत है', 'रुको',
];
const FILLERS = ['raju', 'राजू', 'bhai', 'भाई', 'abhi', 'अभी', 'yaar', 'यार'];
const YES_RE = new RegExp(`^(?:(?:${words([...YES, ...FILLERS])})\\s*)+$`, 'u');
const NO_RE = new RegExp(`^(?:(?:${words([...NO, ...FILLERS])})\\s*)+$`, 'u');
const STARTS_WITH_NO_RE = new RegExp(`^(?:${words(NO)})\\s+`, 'u');
const ANY_YES_WORD_RE = new RegExp(words(YES), 'u');
const ANY_NO_WORD_RE = new RegExp(words(NO), 'u');

const ORDINALS = {
  1: ['pehla', 'pahla', 'pehli', 'pahli', 'pehle', 'first', 'पहला', 'पहली', 'पहले', 'ek', 'एक', 'one'],
  2: ['doosra', 'dusra', 'doosri', 'dusri', 'doosre', 'dusre', 'second', 'दूसरा', 'दूसरी', 'दूसरे', 'do', 'दो', 'two'],
  3: ['teesra', 'tisra', 'teesri', 'tisri', 'third', 'तीसरा', 'तीसरी', 'तीसरे', 'teen', 'तीन', 'three'],
  4: ['chautha', 'chauthi', 'fourth', 'चौथा', 'चौथी', 'char', 'चार', 'four'],
  5: ['paanchva', 'panchva', 'paanchvan', 'fifth', 'पांचवा', 'पांचवां', 'पाँचवाँ', 'पांच', 'five'],
};
const ORDINAL_LOOKUP = new Map();
for (const [n, list] of Object.entries(ORDINALS)) for (const w of list) ORDINAL_LOOKUP.set(normalize(w), Number(n));
const CHOICE_RE = new RegExp(
  `^(?:${words(['number', 'no', 'नंबर'])}\\s*)?(?<pick>\\d{1,2}|${words(Object.values(ORDINALS).flat())})(?:\\s*${words(['number', 'नंबर', 'wala', 'vala', 'wali', 'वाला', 'वाली', 'वाले', 'wale'])})?(?:\\s+.*)?$`,
  'u',
);

/** "pehla", "2", "number 2", "दूसरा वाला" -> 1-based number, else null. */
export function parseChoice(text) {
  const m = CHOICE_RE.exec(text);
  if (!m) return null;
  const pick = m.groups.pick;
  if (/^\d+$/.test(pick)) return Number(pick);
  return ORDINAL_LOOKUP.get(normalize(pick)) ?? null;
}

// --- assignment ("Rahul ko bolo ki ...") -----------------------------------

const ASSIGN_VERBS = words([
  'bolo', 'bol do', 'bol dena', 'bolna', 'bol de', 'boldo', 'bolde', 'bol', 'batao', 'bata do', 'bata dena', 'batana', 'bata de',
  'batado', 'kaho', 'keh do', 'kah do', 'keh dena', 'kah dena', 'kehna', 'kahna', 'keh de', 'kah de', 'kehdo',
  'yaad dilao', 'yaad dila do', 'yaad dilana', 'yaad dila dena', 'yad dilao', 'yad dila do', 'yaad dilado',
  'remind karo', 'remind kar do', 'remind kardo', 'remind karna', 'remind kar dena',
  'message karo', 'message kar do', 'msg karo', 'msg kar do', 'inform karo', 'inform kar do', 'tell',
  'बोलो', 'बोल दो', 'बोल देना', 'बोलना', 'बोल दे', 'बताओ', 'बता दो', 'बता देना', 'बताना', 'बता दे',
  'कहो', 'कह दो', 'कह देना', 'कहना', 'कह दे', 'याद दिलाओ', 'याद दिला दो', 'याद दिलाना', 'याद दिला देना',
  'रिमाइंड करो', 'रिमाइंड कर दो', 'मैसेज करो', 'मैसेज कर दो',
]);
const COMPLEMENTIZER = words(['ki', 'k', 'kee', 'कि', 'की', 'that']);
const TO = words(['ko', 'kou', 'को', 'se', 'से']);
const OBLIQUE_TAIL = words(['ko', 'ka', 'ke liye', 'ke', 'को', 'का', 'के लिए', 'के']);

const ASSIGN_VERB_FIRST_RE = new RegExp(`^(?<verb>${ASSIGN_VERBS})(?:\\s+(?:${COMPLEMENTIZER}))?\\s+(?<rest>.+)$`, 'u');
const ENGLISH_ASSIGN_RE = /^(?:tell|ask|remind|inform)\s+(?<name>.+?)\s+(?:to|that)\s+(?<task>.+)$/u;

// --- remind me ------------------------------------------------------------

const SELF = words(['mujhe', 'muje', 'mujhko', 'mujko', 'mjhe', 'mereko', 'merko', 'mere ko', 'मुझे', 'मुझको', 'मेरे को', 'मेरेको']);
const SELF_VERBS = words([
  'yaad dilana', 'yaad dila dena', 'yaad dilaana', 'yaad dilao', 'yaad dila do', 'yaad karana', 'yaad kara dena', 'yad dilana',
  'yad dila dena', 'yaad dilwana', 'remind karna', 'remind kar dena', 'remind karo', 'remind kar do', 'reminder lagao',
  'reminder laga do', 'reminder set karo', 'reminder set kar do', 'yaad rakhna',
  'याद दिलाना', 'याद दिला देना', 'याद दिलाओ', 'याद दिला दो', 'याद कराना', 'याद करा देना', 'रिमाइंड करना',
  'रिमाइंड कर देना', 'रिमाइंड करो', 'रिमाइंड कर दो', 'रिमाइंडर लगाओ', 'रिमाइंडर लगा दो', 'याद रखना',
]);
const SELF_PATTERNS = [
  new RegExp(`^(?:${SELF})\\s+(?:${SELF_VERBS})(?:\\s+(?:${COMPLEMENTIZER}))?\\s+(?<task>.+)$`, 'u'),
  new RegExp(`^(?:${SELF_VERBS})(?:\\s+(?:${COMPLEMENTIZER}))?\\s+(?<task>.+)$`, 'u'),
  new RegExp(`^(?:${SELF})\\s+(?<task>.+?)\\s+(?:${words(['ki', 'की', 'ka', 'का'])}\\s+)?(?:${SELF_VERBS})$`, 'u'),
  new RegExp(`^(?<task>.+?)\\s+(?:(?:${words(['ki', 'की', 'ka', 'का'])})\\s+)?(?:(?:${SELF})\\s+)?(?:${SELF_VERBS})$`, 'u'),
  /^remind me\s+(?:to|that|about)\s+(?<task>.+)$/u,
];

// --- other intents ----------------------------------------------------------

const DONE_MARKERS = words([
  'ho gaya', 'ho gya', 'hogaya', 'hogya', 'ho gayi', 'ho gai', 'ho gyi', 'hogyi', 'ho gaye', 'ho chuka', 'kar diya', 'kr diya',
  'kardiya', 'krdiya', 'kar liya', 'kr liya', 'karliya', 'krliya', 'kar di', 'kar li', 'done', 'complete', 'completed',
  'khatam', 'khatm', 'khtm', 'pura', 'poora', 'finish', 'finished',
  'हो गया', 'हो गई', 'हो गयी', 'हो गए', 'हो चुका', 'कर दिया', 'कर लिया', 'कर दी', 'कर ली', 'पूरा', 'खत्म', 'ख़त्म',
  'डन', 'कंप्लीट', 'कम्प्लीट', 'फिनिश',
]);
const DONE_RE = new RegExp(DONE_MARKERS, 'gu');
const TASK_FILLERS_RE = new RegExp(
  words([
    'mera', 'meri', 'mere', 'maine', 'mene', 'wala', 'vala', 'wali', 'vali', 'wale', 'vale', 'kaam', 'kam', 'task', 'ka', 'ki',
    'ke', 'ne', 'hai', 'he', 'bhi', 'woh', 'vo', 'wo', 'yeh', 'ye', 'raju', 'वाला', 'वाली', 'वाले', 'मेरा', 'मेरी', 'मेरे',
    'मैंने', 'काम', 'टास्क', 'का', 'की', 'के', 'ने', 'है', 'भी', 'वो', 'वह', 'यह', 'ये', 'राजू',
  ]),
  'gu',
);
const QUESTION = words(['kya', 'kyaa', 'क्या']);
const MY = words(['mere', 'mera', 'meri', 'mujhe', 'muje', 'mujhko', 'apne', 'apna', 'apni', 'मेरे', 'मेरा', 'मेरी', 'मुझे', 'मुझको', 'अपने', 'अपना', 'अपनी']);
const TASK_WORDS = words(['kaam', 'kam', 'task', 'tasks', 'reminder', 'reminders', 'काम', 'टास्क', 'रिमाइंडर']);
const PENDING_WORDS = words(['baaki', 'baki', 'pending', 'बाकी', 'बाक़ी', 'पेंडिंग']);
const ASSIGNED_RE = new RegExp(
  `(?:${words(['maine', 'mene', 'मैंने', 'मेने'])})\\s+.*(?:${words(['diye', 'diya', 'di', 'bheje', 'bheja', 'bola', 'bole', 'kaha', 'दिए', 'दिया', 'दी', 'भेजे', 'भेजा', 'बोला', 'कहा'])})`,
  'u',
);
const FRIEND_STATUS_RES = [
  new RegExp(`^(?:(?:${QUESTION})\\s+)?(?<name>.+?)\\s+(?:${words(['ne', 'ने'])})\\s+.+$`, 'u'),
  new RegExp(`^(?:(?:${QUESTION})\\s+)?(?<name>.+?)\\s+(?:${words(['ka', 'ki', 'ke', 'का', 'की', 'के'])})\\s+(?:${TASK_WORDS}).*$`, 'u'),
];
const FRIENDS_RE = new RegExp(
  `(?:${words(['dost', 'doston', 'friends', 'friend', 'दोस्त', 'दोस्तों'])}).*(?:${words(['kaun', 'kon', 'batao', 'dikhao', 'list', 'kitne', 'कौन', 'बताओ', 'दिखाओ', 'लिस्ट', 'कितने'])})|^(?:${words(['friend list', 'dost list', 'friends', 'मेरे दोस्त'])})$`,
  'u',
);
const GREETING_RE = new RegExp(
  `^(?:${words(['hello', 'hi', 'hey', 'helo', 'namaste', 'namaskar', 'namaskaar', 'kaise ho', 'kaisa hai', 'kaise hain', 'good morning', 'good evening', 'good night', 'gm', 'ram ram', 'jai shri krishna', 'sat sri akal', 'salaam', 'adaab', 'नमस्ते', 'नमस्कार', 'हेलो', 'हैलो', 'हाय', 'कैसे हो', 'कैसे हैं', 'राम राम', 'गुड मॉर्निंग'])})(?:\\s+.*)?$`,
  'u',
);
const HELP_RE = new RegExp(
  `${words(['help', 'madad', 'मदद', 'हेल्प', 'kya kar sakte ho', 'kya kar sakta hai', 'kya karta hai', 'kya karte ho', 'kaise use', 'kaise chalate', 'samjhao', 'क्या कर सकते हो', 'क्या कर सकता है', 'क्या करता है', 'कैसे इस्तेमाल', 'समझाओ'])}`,
  'u',
);
const THANKS_RE = new RegExp(
  `^(?:${words(['thank you', 'thanks', 'thank u', 'thanku', 'thnx', 'shukriya', 'dhanyavad', 'dhanyawad', 'dhanyavaad', 'धन्यवाद', 'शुक्रिया', 'थैंक यू', 'थैंक्यू'])})(?:\\s+.*)?$`,
  'u',
);
const LIST_MY_RES = [
  new RegExp(`(?:${MY}).*(?:${TASK_WORDS})|(?:${TASK_WORDS}).*(?:${MY})`, 'u'),
  new RegExp(`(?:${PENDING_WORDS}).*(?:${TASK_WORDS})|(?:${TASK_WORDS}).*(?:${PENDING_WORDS})`, 'u'),
  new RegExp(`(?:${words(['mujhe', 'muje', 'मुझे', 'aaj', 'आज'])})\\s+(?:${QUESTION})\\s+(?:${QUESTION}\\s+)?(?:${words(['karna', 'करना'])})`, 'u'),
  new RegExp(`^(?:${TASK_WORDS})(?:\\s+(?:${words(['batao', 'dikhao', 'बताओ', 'दिखाओ'])}))?$`, 'u'),
];

/** Tidies a task phrase: drops leading "ki", trailing "na"/"please"/"raju". */
export function tidyTask(task, { verbFinal = false } = {}) {
  let t = task.trim();
  t = t.replace(new RegExp(`^(?:${COMPLEMENTIZER})\\s+`, 'u'), '');
  t = t.replace(new RegExp(`\\s+(?:${words(['na', 'ना', 'raju', 'राजू', 'please', 'zara', 'jara', 'जरा'])})$`, 'u'), '');
  if (verbFinal) {
    t = t.replace(new RegExp(`\\s+(?:${OBLIQUE_TAIL})$`, 'u'), '');
    // "complete karne" -> "complete karna", "भेजने" -> "भेजना"
    t = t.replace(/ne$/u, 'na').replace(/ने$/u, 'ना');
  }
  return t.replace(/\s+/g, ' ').trim();
}

/**
 * Splits "<name> ko <rest>" at each possible "ko/se" and prefers the split
 * whose name part matches a friend (so "mummy ko call karne ko Rahul ko bolo"
 * still finds Rahul).
 */
function nameSplits(text) {
  const re = new RegExp(`\\s+(?:${TO})\\s+`, 'gu');
  const splits = [];
  for (const m of text.matchAll(re)) {
    splits.push({ name: text.slice(0, m.index).trim(), rest: text.slice(m.index + m[0].length).trim() });
  }
  return splits;
}

function matchAssign(text, friends) {
  const english = ENGLISH_ASSIGN_RE.exec(text);
  if (english) return { name: english.groups.name, task: tidyTask(english.groups.task) };

  // "bolo Rahul ko ki ..." or "bolo ki ..." (name missing)
  const verbFirst = ASSIGN_VERB_FIRST_RE.exec(text);
  if (verbFirst) {
    const rest = verbFirst.groups.rest;
    const inner = nameSplits(rest)[0];
    if (inner && inner.name.split(' ').length <= 3) {
      return { name: inner.name, task: tidyTask(inner.rest) };
    }
    return { name: null, task: tidyTask(rest) };
  }

  const candidates = [];
  // "<task> karne ko / ke liye <Name> ko bolo": the name sits right before the final verb.
  const tailName = new RegExp(
    `^(?<task>.+?)\\s+(?:${OBLIQUE_TAIL})\\s+(?<name>\\S+(?:\\s+\\S+)?)\\s+(?:${TO})\\s+(?:${ASSIGN_VERBS})$`,
    'u',
  ).exec(text);
  if (tailName) {
    candidates.push({ name: tailName.groups.name, task: tidyTask(tailName.groups.task, { verbFinal: true }) });
  }
  for (const split of nameSplits(text)) {
    const first = new RegExp(`^(?:${ASSIGN_VERBS})(?:\\s+(?:${COMPLEMENTIZER}))?(?:\\s+(?<task>.+))?$`, 'u').exec(split.rest);
    if (first) {
      candidates.push({ name: split.name, task: first.groups.task ? tidyTask(first.groups.task) : null });
      continue;
    }
    const last = new RegExp(`^(?<task>.+?)\\s+(?:${ASSIGN_VERBS})$`, 'u').exec(split.rest);
    if (last) candidates.push({ name: split.name, task: tidyTask(last.groups.task, { verbFinal: true }) });
  }
  if (!candidates.length) return null;
  if (friends?.length) {
    const known = candidates.find((c) => matchFriend(c.name, friends).status !== 'none');
    if (known) return known;
  }
  return candidates[0];
}

function matchSelf(text) {
  for (const re of SELF_PATTERNS) {
    const m = re.exec(text);
    if (m) {
      const task = tidyTask(m.groups.task);
      if (task) return { task };
    }
  }
  return null;
}

function cleanTaskQuery(text) {
  return text.replace(DONE_RE, ' ').replace(TASK_FILLERS_RE, ' ').replace(/\s+/g, ' ').trim() || null;
}

/**
 * Understands one utterance.
 * @param {string} rawText
 * @param {{now?:number, tz?:string, awaiting?:string|null, friends?:object[]}} ctx
 */
export function parseRules(rawText, { now = Date.now(), tz, awaiting = null, friends = [] } = {}) {
  const out = emptyInterpretation('rules');
  const text = stripWakeWords(normalize(rawText));
  if (!text) return { ...out, intent: 'greeting' };

  if (YES_RE.test(text)) return { ...out, intent: 'confirm_yes' };
  if (NO_RE.test(text)) return { ...out, intent: 'confirm_no' };

  const due = parseDue(text, { now, tz });
  const rest = due ? removeSpans(due.text, due.spans) : text;
  const dueAt = due?.dueAt ?? null;

  // "nahi, parso tak" while Raju is confirming -> change the deadline.
  if (awaiting === 'confirm' && due && STARTS_WITH_NO_RE.test(text)) {
    return { ...out, intent: 'provide_info', dueAt, correction: true };
  }

  if (awaiting === 'which_friend' || awaiting === 'which_task') {
    const choice = parseChoice(text);
    if (choice) return { ...out, intent: 'provide_info', choice };
  }

  const assign = matchAssign(rest, friends);
  if (assign) {
    return { ...out, intent: 'assign_task', friendName: assign.name, taskText: assign.task || null, dueAt };
  }
  const self = matchSelf(rest);
  if (self) return { ...out, intent: 'remind_me', forSelf: true, taskText: self.task, dueAt };

  // Raju asked a question; treat the answer as information for it.
  if (awaiting === 'due' || awaiting === 'task' || awaiting === 'friend' || awaiting === 'which_friend') {
    const answer = tidyTask(rest.replace(new RegExp(`\\s+(?:${TO})$`, 'u'), ''));
    return { ...out, intent: 'provide_info', dueAt, taskText: answer || null, friendName: answer || null };
  }
  if (awaiting === 'confirm' && due) return { ...out, intent: 'provide_info', dueAt, correction: true };

  if (THANKS_RE.test(text)) return { ...out, intent: 'thanks' };

  if (ASSIGNED_RE.test(rest) || /\b(?:assigned|status)\b/u.test(rest)) return { ...out, intent: 'list_assigned' };
  if (new RegExp(QUESTION, 'u').test(rest)) {
    for (const re of FRIEND_STATUS_RES) {
      const m = re.exec(rest);
      if (m && !new RegExp(`^(?:${MY})$`, 'u').test(m.groups.name)) {
        const name = m.groups.name.trim();
        if (friends.length === 0 || matchFriend(name, friends).status !== 'none') {
          return { ...out, intent: 'list_assigned', friendName: name };
        }
      }
    }
  }

  DONE_RE.lastIndex = 0;
  if (DONE_RE.test(rest)) {
    DONE_RE.lastIndex = 0;
    return { ...out, intent: 'complete_task', taskQuery: cleanTaskQuery(rest) };
  }

  if (FRIENDS_RE.test(rest)) return { ...out, intent: 'list_friends' };
  if (LIST_MY_RES.some((re) => re.test(rest))) return { ...out, intent: 'list_my_tasks' };
  if (GREETING_RE.test(text)) return { ...out, intent: 'greeting' };
  if (HELP_RE.test(text)) return { ...out, intent: 'help' };

  // A lone "haan ji, bhej do" mixed with other words while confirming.
  if (awaiting === 'confirm') {
    if (ANY_NO_WORD_RE.test(text)) return { ...out, intent: 'confirm_no' };
    if (ANY_YES_WORD_RE.test(text)) return { ...out, intent: 'confirm_yes' };
  }
  return out;
}

