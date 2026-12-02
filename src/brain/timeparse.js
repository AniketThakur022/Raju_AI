// Hinglish deadline parsing and formatting.
//
// parseDue("kal shaam 5 baje tak", {now, tz}) -> epoch ms for tomorrow 17:00 local,
// plus the character spans of the time phrase so it can be cut out of the task text.
// describeTime(epoch) -> { text: "kal shaam 5 baje", speech: "कल शाम पाँच बजे" }.
//
// Works on Roman and Devanagari input (see normalize() in text.js).

import { normalize, words } from './text.js';

export const DEFAULT_TZ = 'Asia/Kolkata';
/** Time used when only a day is given ("kal tak" = tomorrow 9 PM). */
export const END_OF_DAY = { hour: 21, minute: 0 };
const PART_DEFAULTS = {
  morning: { hour: 9, minute: 0 },
  afternoon: { hour: 14, minute: 0 },
  evening: { hour: 18, minute: 0 },
  night: { hour: 21, minute: 0 },
};

// ---------------------------------------------------------------------------
// Time-zone helpers (no external library; uses Intl).

const formatters = new Map();
function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
    formatters.set(tz, f);
  }
  return f;
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Local calendar parts of an instant in a time zone. weekday: 0 = Sunday. */
export function zonedParts(epochMs, tz = DEFAULT_TZ) {
  const parts = formatter(tz).formatToParts(new Date(epochMs));
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: WEEKDAY_SHORT.indexOf(get('weekday')),
  };
}

function offsetAt(epochMs, tz) {
  const p = zonedParts(epochMs, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** Local date/time in a zone -> epoch ms. Day/month overflow is normalised. */
export function zonedToEpoch({ year, month, day, hour = 0, minute = 0 }, tz = DEFAULT_TZ) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = offsetAt(guess, tz);
  let result = guess - first;
  const second = offsetAt(result, tz);
  if (second !== first) result = guess - second;
  return result;
}

/** Calendar date `days` after the local date of `epochMs`. */
export function addLocalDays(epochMs, days, tz = DEFAULT_TZ) {
  const p = zonedParts(epochMs, tz);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function sameLocalDate(a, b) {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

// ---------------------------------------------------------------------------
// Vocabulary (written naturally; words() normalises it the same way as input).

const NUMBER_WORDS = {
  1: ['ek', 'one', 'एक'],
  2: ['do', 'two', 'दो'],
  3: ['teen', 'tin', 'three', 'तीन'],
  4: ['char', 'chaar', 'four', 'चार'],
  5: ['paanch', 'panch', 'five', 'पाँच', 'पांच'],
  6: ['chhe', 'chhah', 'chah', 'che', 'cheh', 'six', 'छह', 'छः', 'छे', 'छै'],
  7: ['saat', 'seven', 'सात'],
  8: ['aath', 'eight', 'आठ'],
  9: ['nau', 'nine', 'नौ'],
  10: ['das', 'ten', 'दस'],
  11: ['gyarah', 'gyara', 'eleven', 'ग्यारह'],
  12: ['barah', 'bara', 'twelve', 'बारह'],
  15: ['pandrah', 'pandra', 'fifteen', 'पंद्रह', 'पन्द्रह'],
  20: ['bees', 'twenty', 'बीस'],
  30: ['tees', 'thirty', 'तीस'],
  45: ['paintalis', 'पैंतालीस'],
};
const FRACTION_WORDS = {
  0.5: ['aadha', 'aadhe', 'adha', 'adhe', 'aadhi', 'half', 'आधा', 'आधे', 'आधी'],
  1.5: ['dedh', 'derh', 'डेढ़', 'डेढ'],
  2.5: ['dhai', 'dhaai', 'ढाई'],
};
const NUMBER_LOOKUP = new Map();
for (const [value, list] of Object.entries({ ...NUMBER_WORDS, ...FRACTION_WORDS })) {
  for (const w of list) NUMBER_LOOKUP.set(normalize(w), Number(value));
}
const NUM = `(?:\\d{1,3}(?:\\.5)?|${words(Object.values(NUMBER_WORDS).flat())})`;
const NUM_OR_FRACTION = `(?:${NUM}|${words(Object.values(FRACTION_WORDS).flat())})`;

function toNumber(token) {
  const t = normalize(token);
  if (/^\d+(\.5)?$/.test(t)) return Number(t);
  return NUMBER_LOOKUP.get(t) ?? null;
}

const UNITS = {
  minute: ['minute', 'minutes', 'min', 'mins', 'minat', 'minit', 'मिनट', 'मिनिट'],
  hour: ['ghanta', 'ghante', 'ghanton', 'ghantey', 'hour', 'hours', 'hr', 'hrs', 'घंटा', 'घंटे', 'घंटों', 'घण्टे'],
  day: ['din', 'dino', 'dinon', 'day', 'days', 'दिन', 'दिनों'],
  week: ['hafta', 'hafte', 'haftey', 'hafton', 'week', 'weeks', 'हफ्ता', 'हफ़्ते', 'हफ्ते', 'हफ्तों', 'सप्ताह'],
  month: ['mahina', 'mahine', 'mahino', 'month', 'months', 'महीना', 'महीने', 'महीनों'],
};
const UNIT_LOOKUP = new Map();
for (const [unit, list] of Object.entries(UNITS)) for (const w of list) UNIT_LOOKUP.set(normalize(w), unit);

const DAY_WORDS = {
  today: ['aaj', 'aj', 'आज', 'today'],
  tomorrow: ['kal', 'kl', 'कल', 'tomorrow', 'tmrw', 'tomorow'],
  dayAfter: ['parso', 'parson', 'parsoun', 'parsho', 'परसों', 'परसो', 'day after tomorrow'],
};
const WEEKDAYS = [
  ['ravivar', 'raviwar', 'ravivaar', 'itvar', 'itwar', 'itvaar', 'etwar', 'sunday', 'रविवार', 'इतवार'],
  ['somvar', 'somwar', 'somvaar', 'somwaar', 'sombar', 'monday', 'सोमवार'],
  ['mangalvar', 'mangalwar', 'mangalvaar', 'tuesday', 'मंगलवार'],
  ['budhvar', 'budhwar', 'budhvaar', 'wednesday', 'बुधवार'],
  ['guruvar', 'guruwar', 'guruvaar', 'brihaspativar', 'veervar', 'thursday', 'गुरुवार', 'बृहस्पतिवार', 'वीरवार'],
  ['shukravar', 'shukrawar', 'shukravaar', 'sukravar', 'friday', 'शुक्रवार'],
  ['shanivar', 'shaniwar', 'shanivaar', 'saturday', 'शनिवार'],
];
const MONTHS = [
  ['january', 'jan', 'janvari', 'janwari', 'जनवरी'],
  ['february', 'feb', 'farvari', 'farwari', 'pharvari', 'फ़रवरी', 'फरवरी'],
  ['march', 'मार्च'],
  ['april', 'apr', 'aprail', 'अप्रैल'],
  ['may', 'मई'],
  ['june', 'jun', 'joon', 'जून'],
  ['july', 'jul', 'julai', 'जुलाई'],
  ['august', 'aug', 'agast', 'अगस्त'],
  ['september', 'sep', 'sept', 'sitambar', 'सितंबर', 'सितम्बर'],
  ['october', 'oct', 'aktubar', 'aktoobar', 'अक्टूबर'],
  ['november', 'nov', 'navambar', 'नवंबर', 'नवम्बर'],
  ['december', 'dec', 'disambar', 'दिसंबर', 'दिसम्बर'],
];
const PARTS = {
  morning: ['subah', 'subha', 'subeh', 'sube', 'morning', 'सुबह'],
  afternoon: ['dopahar', 'dopehar', 'dupahar', 'dopaher', 'dophar', 'afternoon', 'noon', 'दोपहर'],
  evening: ['shaam', 'sham', 'evening', 'शाम'],
  night: ['raat', 'rat', 'night', 'tonight', 'रात'],
};
const BAJE = ['baje', 'bje', 'bajay', 'बजे', 'o clock', 'oclock'];
const NEXT = ['agle', 'agla', 'agli', 'next', 'aane wale', 'aanewale', 'अगले', 'अगला', 'अगली', 'आने वाले'];
const THIS = ['is', 'iss', 'this', 'इस'];
// Words that belong to the time phrase when they sit right next to it.
const MARKERS_AFTER = [
  'tak', 'tk', 'तक', 'se pehle', 'se pahle', 'se phle', 'से पहले', 'ke pehle', 'के पहले', 'pehle', 'पहले',
  'ko', 'को', 'ke', 'के', 'wale', 'vaale', 'वाले',
];
const MARKERS_BEFORE = ['by', 'before', 'until', 'till', 'in', 'within', 'at', 'on'];

const lookup = (groups) => {
  const m = new Map();
  groups.forEach((list, i) => list.forEach((w) => m.set(normalize(w), i)));
  return m;
};
const WEEKDAY_LOOKUP = lookup(WEEKDAYS);
const MONTH_LOOKUP = lookup(MONTHS);
const PART_LOOKUP = new Map();
for (const [part, list] of Object.entries(PARTS)) for (const w of list) PART_LOOKUP.set(normalize(w), part);
const DAY_LOOKUP = new Map();
for (const [day, list] of Object.entries(DAY_WORDS)) for (const w of list) DAY_LOOKUP.set(normalize(w), day);

const S = '\\s+';
const opt = (src) => `(?:${src})?`;
const DURATION_TAIL = words([
  'mein', 'me', 'mai', 'men', 'main', 'में', 'ke andar', 'के अंदर', 'ke bheetar', 'के भीतर',
  'baad', 'bad', 'बाद', 'ke baad', 'के बाद', 'later',
]);

// Each pattern: [kind, regex]. Named groups carry the values.
const PATTERNS = [
  ['duration', new RegExp(
    `(?<num>${NUM_OR_FRACTION})${S}(?<unit>${words(Object.values(UNITS).flat())})${opt(`${S}${DURATION_TAIL}`)}`, 'gu')],
  ['duration', new RegExp(
    `(?<frac>${words(['sava', 'sawa', 'सवा', 'saade', 'sade', 'saadhe', 'sadhe', 'साढ़े', 'साढे', 'paune', 'पौने'])})${S}(?<num>${NUM})${S}(?<unit>${words([...UNITS.hour, ...UNITS.day])})${opt(`${S}${DURATION_TAIL}`)}`, 'gu')],
  ['clock', new RegExp(
    `(?<frac>${words(['sava', 'sawa', 'सवा', 'saade', 'sade', 'saadhe', 'sadhe', 'साढ़े', 'साढे', 'paune', 'pone', 'पौने'])})${S}(?<h>${NUM})${opt(`${S}${words(BAJE)}`)}`, 'gu')],
  ['clock', new RegExp(`(?<fw>${words(['dedh', 'derh', 'डेढ़', 'डेढ', 'dhai', 'dhaai', 'ढाई'])})${S}${words(BAJE)}`, 'gu')],
  ['clock', new RegExp(
    `(?<h>${NUM})${S}${words(['bajkar', 'bajke', 'baj kar', 'बजकर', 'बज कर'])}${S}(?<m>${NUM})${opt(`${S}${words(['minute', 'minat', 'min', 'मिनट'])}`)}${opt(`${S}${words(['par', 'पर'])}`)}`, 'gu')],
  ['clock', new RegExp(`(?<![\\p{L}\\p{M}\\p{N}:.])(?<h>\\d{1,2})(?:[:.](?<m>\\d{2}))?\\s*(?<ap>am|pm|a m|p m)(?![\\p{L}\\p{M}\\p{N}])`, 'gu')],
  ['clock', new RegExp(`(?<h>\\d{1,2}|${NUM})(?:[:.](?<m>\\d{2}))?${S}${words(BAJE)}`, 'gu')],
  ['clock', new RegExp(`(?<![\\p{L}\\p{M}\\p{N}:.])(?<h>[01]?\\d|2[0-3])[:.](?<m>[0-5]\\d)(?![\\p{L}\\p{M}\\p{N}])`, 'gu')],
  ['date', new RegExp(`(?<d>\\d{1,2})${opt('st|nd|rd|th')}${S}${opt(`of${S}`)}(?<mon>${words(MONTHS.flat())})`, 'gu')],
  ['date', new RegExp(`(?<mon>${words(MONTHS.flat())})${S}(?<d>\\d{1,2})${opt('st|nd|rd|th')}(?![\\p{L}\\p{M}\\p{N}])`, 'gu')],
  ['date', new RegExp(`(?<d>\\d{1,2})${opt('st|nd|rd|th')}\\s*${words(['tarikh', 'tareekh', 'tarik', 'tareek', 'तारीख', 'तारीख़', 'तारिख'])}`, 'gu')],
  ['week', new RegExp(`(?<which>${words([...NEXT, ...THIS])})${S}${words([...UNITS.week])}`, 'gu')],
  ['month', new RegExp(`${words(NEXT)}${S}${words(UNITS.month)}`, 'gu')],
  ['weekday', new RegExp(`${opt(`(?<which>${words([...NEXT, ...THIS])})${S}`)}(?<wd>${words(WEEKDAYS.flat())})`, 'gu')],
  ['day', new RegExp(`(?<dw>${words(Object.values(DAY_WORDS).flat())})`, 'gu')],
  ['part', new RegExp(`(?<pw>${words(Object.values(PARTS).flat())})`, 'gu')],
];

const MARKER_AFTER_RE = new RegExp(`^\\s+(?:${words(MARKERS_AFTER)})`, 'u');
const MARKER_BEFORE_RE = new RegExp(`(?:${words(MARKERS_BEFORE)})\\s+$`, 'u');

function findComponents(text) {
  const found = [];
  for (const [kind, re] of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      found.push({ kind, start: m.index, end: m.index + m[0].length, groups: m.groups ?? {}, raw: m[0] });
    }
  }
  // Prefer longer matches, then earlier patterns; drop overlaps.
  found.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const kept = [];
  for (const f of found) {
    if (kept.some((k) => f.start < k.end && k.start < f.end)) continue;
    kept.push(f);
  }
  return kept.sort((a, b) => a.start - b.start);
}

function clockFrom(groups) {
  if (groups.fw) {
    const v = toNumber(groups.fw); // dedh = 1.5, dhai = 2.5
    return { h: Math.floor(v), m: 30, ampm: null };
  }
  let h = toNumber(groups.h);
  let m = groups.m !== undefined ? toNumber(groups.m) ?? Number(groups.m) : 0;
  if (h === null || !Number.isInteger(h)) return null;
  if (groups.frac) {
    const f = normalize(groups.frac);
    if (/^(sava|sawa|सवा)$/.test(f)) m = 15;
    else if (/^(saade|sade|saadhe|sadhe|साढे)$/.test(f)) m = 30;
    else {
      h = h - 1 === 0 ? 12 : h - 1; // paune 5 = 4:45
      m = 45;
    }
  }
  if (h > 23 || m > 59) return null;
  const ap = groups.ap ? groups.ap.replace(/\s/g, '') : null;
  if (ap && (h < 1 || h > 12)) return null;
  return { h, m, ampm: ap };
}

function to24h({ h, m, ampm }, part) {
  if (ampm) {
    if (ampm === 'pm' && h < 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    return { h, m };
  }
  if (h >= 13 || h === 0) return { h, m };
  switch (part) {
    case 'morning':
      return { h, m };
    case 'afternoon':
      return { h: h <= 6 ? h + 12 : h, m };
    case 'evening':
      return { h: h < 12 ? h + 12 : h, m };
    case 'night':
      if (h === 12) return { h: 0, m, nextDay: true };
      if (h <= 4) return { h, m, nextDay: true };
      return { h: h + 12, m };
    default:
      if (h === 12) return { h: 12, m };
      if (h <= 6) return { h: h + 12, m }; // "5 baje" usually means 5 PM
      return { h, m, ambiguous: true }; // 7–11: morning or evening, decided below
  }
}

/**
 * Finds a deadline in a Hinglish utterance.
 * @returns {null | {dueAt:number, spans:[number,number][], phrase:string, text:string}}
 *   `text` is the normalised input; spans index into it.
 */
export function parseDue(input, { now = Date.now(), tz = DEFAULT_TZ } = {}) {
  const text = normalize(input);
  const comps = findComponents(text);
  if (!comps.length) return null;

  const pick = (kind) => comps.find((c) => c.kind === kind);
  const today = zonedParts(now, tz);
  const used = [];

  // Relative durations: "2 ghante mein", "aadhe ghante mein", "3 din mein".
  const dur = pick('duration');
  let date = null;
  let explicitDay = false;
  if (dur) {
    let n = toNumber(dur.groups.num);
    if (dur.groups.frac) {
      const f = normalize(dur.groups.frac);
      if (/^(sava|sawa|सवा)$/.test(f)) n += 0.25;
      else if (/^(paune|पौने)$/.test(f)) n -= 0.25;
      else n += 0.5;
    }
    const unit = UNIT_LOOKUP.get(normalize(dur.groups.unit));
    used.push(dur);
    if (n !== null && n > 0) {
      if (unit === 'minute' || unit === 'hour') {
        const ms = n * (unit === 'minute' ? 60_000 : 3_600_000);
        return finish(text, used, now + Math.round(ms));
      }
      const days = unit === 'day' ? n : unit === 'week' ? n * 7 : n * 30;
      date = addLocalDays(now, Math.round(days), tz);
      explicitDay = true;
    }
  }

  // Calendar day.
  if (!date) {
    const dayWord = pick('day');
    const weekday = pick('weekday');
    const dateComp = pick('date');
    const week = pick('week');
    const month = pick('month');
    if (dateComp) {
      used.push(dateComp);
      const d = Number(dateComp.groups.d);
      if (dateComp.groups.mon) {
        const mon = MONTH_LOOKUP.get(normalize(dateComp.groups.mon)) + 1;
        let year = today.year;
        if (mon < today.month || (mon === today.month && d < today.day)) year += 1;
        date = { year, month: mon, day: d };
      } else {
        let { year, month: mon } = today;
        if (d < today.day) {
          mon += 1;
          if (mon > 12) {
            mon = 1;
            year += 1;
          }
        }
        date = { year, month: mon, day: d };
      }
      if (date.day < 1 || date.day > 31) return null;
      explicitDay = true;
    } else if (weekday) {
      used.push(weekday);
      const target = WEEKDAY_LOOKUP.get(normalize(weekday.groups.wd));
      let delta = (target - today.weekday + 7) % 7;
      if (delta === 0) delta = 7;
      date = addLocalDays(now, delta, tz);
      explicitDay = true;
    } else if (dayWord) {
      used.push(dayWord);
      const which = DAY_LOOKUP.get(normalize(dayWord.groups.dw));
      date = addLocalDays(now, which === 'today' ? 0 : which === 'tomorrow' ? 1 : 2, tz);
      explicitDay = true;
    } else if (week) {
      used.push(week);
      const isNext = NEXT.map(normalize).includes(normalize(week.groups.which));
      const toSunday = (7 - today.weekday) % 7;
      date = addLocalDays(now, isNext ? 7 : toSunday, tz);
      explicitDay = true;
    } else if (month) {
      used.push(month);
      date = { year: today.year, month: today.month + 1, day: today.day };
      explicitDay = true;
    }
  }

  // Time of day.
  const partComp = pick('part');
  const part = partComp ? PART_LOOKUP.get(normalize(partComp.groups.pw)) : null;
  if (partComp) used.push(partComp);
  const isTonight = partComp && normalize(partComp.groups.pw) === 'tonight';
  if (isTonight && !date) {
    date = addLocalDays(now, 0, tz);
    explicitDay = true;
  }
  const clockComp = pick('clock');
  let hm = null;
  let nextDay = false;
  let ambiguous = false;
  if (clockComp) {
    const clock = clockFrom(clockComp.groups);
    if (clock) {
      used.push(clockComp);
      const t = to24h(clock, part);
      hm = { hour: t.h, minute: t.m };
      nextDay = Boolean(t.nextDay);
      ambiguous = Boolean(t.ambiguous);
    }
  }
  if (!hm && part) hm = PART_DEFAULTS[part];
  if (!hm && date) hm = END_OF_DAY;
  if (!hm) return null;

  if (date) {
    if (nextDay) date = { ...date, day: date.day + 1 };
    return finish(text, used, zonedToEpoch({ ...date, ...hm }, tz));
  }

  // Only a time was given: today if still ahead, otherwise tomorrow.
  const base = addLocalDays(now, nextDay ? 1 : 0, tz);
  if (ambiguous) {
    for (const hour of [hm.hour, hm.hour + 12]) {
      const at = zonedToEpoch({ ...base, hour, minute: hm.minute }, tz);
      if (at > now) return finish(text, used, at);
    }
    return finish(text, used, zonedToEpoch({ ...addLocalDays(now, 1, tz), ...hm }, tz));
  }
  let at = zonedToEpoch({ ...base, ...hm }, tz);
  if (at <= now && !explicitDay) at = zonedToEpoch({ ...addLocalDays(now, 1, tz), ...hm }, tz);
  return finish(text, used, at);
}

function finish(text, used, dueAt) {
  const spans = used.map((c) => {
    let { start, end } = c;
    // Absorb neighbouring markers: "... tak", "... se pehle", "by ...".
    for (let k = 0; k < 2; k++) {
      const after = MARKER_AFTER_RE.exec(text.slice(end));
      if (after) end += after[0].length;
    }
    const before = MARKER_BEFORE_RE.exec(text.slice(0, start));
    if (before) start -= before[0].length;
    return [start, end];
  });
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && /^\s*$/.test(text.slice(last[1], s[0]))) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  const phrase = merged.map(([a, b]) => text.slice(a, b)).join(' ');
  return { dueAt, spans: merged, phrase, text };
}

/** Removes [start, end) spans from text and tidies whitespace. */
export function removeSpans(text, spans) {
  let out = '';
  let pos = 0;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    out += `${text.slice(pos, a)} `;
    pos = b;
  }
  out += text.slice(pos);
  return out.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Formatting: epoch -> Hinglish ("kal shaam 5 baje") + Devanagari for speech.

const WEEKDAY_NAMES = [
  ['Ravivar', 'रविवार'], ['Somvar', 'सोमवार'], ['Mangalvar', 'मंगलवार'], ['Budhvar', 'बुधवार'],
  ['Guruvar', 'गुरुवार'], ['Shukravar', 'शुक्रवार'], ['Shanivar', 'शनिवार'],
];
const MONTH_NAMES = [
  ['Jan', 'जनवरी'], ['Feb', 'फ़रवरी'], ['March', 'मार्च'], ['April', 'अप्रैल'], ['May', 'मई'], ['June', 'जून'],
  ['July', 'जुलाई'], ['Aug', 'अगस्त'], ['Sept', 'सितंबर'], ['Oct', 'अक्टूबर'], ['Nov', 'नवंबर'], ['Dec', 'दिसंबर'],
];
const HINDI_HOURS = ['', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस', 'ग्यारह', 'बारह'];

function partOfDay(hour) {
  if (hour >= 4 && hour < 12) return ['subah', 'सुबह'];
  if (hour >= 12 && hour < 16) return ['dopahar', 'दोपहर'];
  if (hour >= 16 && hour < 20) return ['shaam', 'शाम'];
  return ['raat', 'रात'];
}

function clockWords(hour, minute) {
  const h12 = hour % 12 || 12;
  const next = (h12 % 12) + 1;
  if (minute === 0) return [`${h12} baje`, `${HINDI_HOURS[h12]} बजे`];
  if (minute === 30) {
    if (h12 === 1) return ['dedh baje', 'डेढ़ बजे'];
    if (h12 === 2) return ['dhai baje', 'ढाई बजे'];
    return [`saade ${h12} baje`, `साढ़े ${HINDI_HOURS[h12]} बजे`];
  }
  if (minute === 15) return [`sava ${h12} baje`, `सवा ${HINDI_HOURS[h12]} बजे`];
  if (minute === 45) return [`paune ${next} baje`, `पौने ${HINDI_HOURS[next]} बजे`];
  const mm = String(minute).padStart(2, '0');
  return [`${h12}:${mm} baje`, `${HINDI_HOURS[h12]} बजकर ${minute} मिनट`];
}

/** "kal shaam 5 baje" / "कल शाम पाँच बजे" relative to now, in the user's zone. */
export function describeTime(epochMs, { now = Date.now(), tz = DEFAULT_TZ } = {}) {
  const t = zonedParts(epochMs, tz);
  let dayText;
  let daySpeech;
  if (sameLocalDate(t, zonedParts(now, tz))) [dayText, daySpeech] = ['aaj', 'आज'];
  else if (sameLocalDate(t, addLocalDays(now, 1, tz))) [dayText, daySpeech] = ['kal', 'कल'];
  else if (sameLocalDate(t, addLocalDays(now, 2, tz))) [dayText, daySpeech] = ['parso', 'परसों'];
  else if (epochMs > now && epochMs - now < 6.5 * 86_400_000) [dayText, daySpeech] = WEEKDAY_NAMES[t.weekday];
  else {
    const [mText, mSpeech] = MONTH_NAMES[t.month - 1];
    [dayText, daySpeech] = [`${t.day} ${mText}`, `${t.day} ${mSpeech}`];
  }
  const [partText, partSpeech] = partOfDay(t.hour);
  const [clockText, clockSpeech] = clockWords(t.hour, t.minute);
  return { text: `${dayText} ${partText} ${clockText}`, speech: `${daySpeech} ${partSpeech} ${clockSpeech}` };
}
