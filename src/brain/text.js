// Text helpers for Hinglish input.
//
// Speech recognition with the hi-IN locale usually returns Devanagari, while
// typed input is usually Roman script, so everything here handles both:
//   - normalize():      lower-cases, unifies Devanagari variants, keeps digits
//   - transliterate():  Devanagari -> rough Roman spelling
//   - phoneticKey():    spelling-insensitive key used to compare names
//   - matchFriend():    finds which friend a spoken name refers to

const DEVANAGARI_DIGITS = '०१२३४५६७८९';
const NUKTA = '\u093C';
const VIRAMA = '\u094D';
const ANUSVARA = '\u0902';
const CHANDRABINDU = '\u0901';
const VISARGA = '\u0903';

// Word boundaries that also work for Devanagari (where \b does not).
export const B = '(?<![\\p{L}\\p{M}\\p{N}])';
export const E = '(?![\\p{L}\\p{M}\\p{N}])';

/** Builds a Unicode-aware whole-word alternation regex source from phrases. */
export function words(list) {
  const sorted = [...new Set(list.map((w) => normalize(w)))].filter(Boolean).sort((a, b) => b.length - a.length);
  return `${B}(?:${sorted.map(escapeRegex).join('|')})${E}`;
}

export function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
}

/**
 * Normalises an utterance for matching. Keeps the script of the input.
 * - NFC, strips zero-width joiners, nukta dots, unifies chandrabindu -> anusvara
 * - Devanagari digits -> ASCII digits
 * - lower-case, punctuation -> spaces (keeps "5:30" / "5.30")
 */
export function normalize(input) {
  let s = String(input ?? '').normalize('NFC');
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(new RegExp(NUKTA, 'g'), '');
  s = s.replace(new RegExp(CHANDRABINDU, 'g'), ANUSVARA);
  s = s.replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
  s = s.toLowerCase();
  s = s.replace(/[।॥,!?;"“”‘’'`()[\]{}…*_#~<>|\\/]/g, ' ');
  s = s.replace(/-/g, ' ');
  s = s.replace(/\.(?!\d)/g, ' ').replace(/(?<!\d)\./g, ' ');
  s = s.replace(/:(?!\d)/g, ' ').replace(/(?<!\d):/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

const CONSONANTS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v',
  'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
};
const NUKTA_CONSONANTS = { 'क': 'q', 'ख': 'kh', 'ग': 'g', 'ज': 'z', 'ड': 'r', 'ढ': 'rh', 'फ': 'f', 'य': 'y' };
const VOWELS = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri',
  'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e',
};
const MATRAS = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};
// Precomposed nukta letters (U+0958–U+095F) -> base + nukta.
const PRECOMPOSED_NUKTA = { 'क़': 'क', 'ख़': 'ख', 'ग़': 'ग', 'ज़': 'ज', 'ड़': 'ड', 'ढ़': 'ढ', 'फ़': 'फ', 'य़': 'य' };

const isDevanagari = (ch) => ch !== undefined && /[\u0900-\u097F]/.test(ch);

/** Rough Devanagari -> Roman transliteration (good enough to compare names). */
export function transliterate(text) {
  let s = String(text ?? '').normalize('NFC');
  s = s.replace(/[\u0958-\u095F]/g, (c) => (PRECOMPOSED_NUKTA[c] ?? c) + NUKTA);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (CONSONANTS[ch]) {
      let latin = CONSONANTS[ch];
      let j = i + 1;
      if (s[j] === NUKTA) {
        latin = NUKTA_CONSONANTS[ch] ?? latin;
        j++;
      }
      const next = s[j];
      if (next === VIRAMA) {
        out += latin;
        i = j;
        continue;
      }
      if (MATRAS[next]) {
        out += latin + MATRAS[next];
        i = j;
        continue;
      }
      // Inherent "a". Dropped at the end of a word ("राहुल" -> "rahul"),
      // except after a conjunct ("आदित्य" -> "aaditya").
      const afterConjunct = s[i - 1] === VIRAMA;
      const atWordEnd = !isDevanagari(next) || next === '\u0964';
      out += atWordEnd && !afterConjunct ? latin : `${latin}a`;
      i = j - 1;
      continue;
    }
    if (VOWELS[ch]) out += VOWELS[ch];
    else if (MATRAS[ch]) out += MATRAS[ch];
    else if (ch === ANUSVARA || ch === CHANDRABINDU) out += 'n';
    else if (ch === VISARGA) out += 'h';
    else if (ch === NUKTA || ch === VIRAMA) continue;
    else if (/[०-९]/.test(ch)) out += String(DEVANAGARI_DIGITS.indexOf(ch));
    else out += ch;
  }
  return out;
}

/**
 * A spelling-insensitive key for names, so that "Rahul", "rahool" and
 * "राहुल" all become "rahul", and "Pooja"/"पूजा" both become "puja".
 */
export function phoneticKey(name) {
  let s = transliterate(String(name ?? '').normalize('NFC')).toLowerCase();
  s = s.replace(/[^a-z]/g, '');
  s = s
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/ck/g, 'k')
    .replace(/c(?!h)/g, 'k');
  s = s.replace(/ee|ii|ie/g, 'i').replace(/oo|uu/g, 'u').replace(/aa/g, 'a');
  s = s.replace(/y$/, 'i');
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

const HONORIFICS = [
  'bhai', 'bhaiya', 'bhaiyya', 'bhaia', 'ji', 'jee', 'didi', 'di', 'sir', 'madam', 'mam', 'bro', 'dost', 'yaar', 'uncle', 'aunty', 'anty',
  'भाई', 'भैया', 'भइया', 'जी', 'दीदी', 'दी', 'सर', 'मैडम', 'दोस्त', 'यार', 'अंकल', 'आंटी',
];
const NAME_PREFIXES = [
  'mere dost', 'mera dost', 'meri dost', 'apne dost', 'apni dost', 'mere friend', 'my friend', 'mere', 'mera', 'meri', 'apne', 'apni',
  'मेरे दोस्त', 'मेरा दोस्त', 'मेरी दोस्त', 'अपने दोस्त', 'अपनी दोस्त', 'मेरे', 'मेरा', 'मेरी', 'अपने', 'अपनी',
];
const PREFIX_RE = new RegExp(`^(?:${NAME_PREFIXES.map(escapeRegex).sort((a, b) => b.length - a.length).join('|')})${E}\\s*`, 'u');
const HONORIFIC_RE = new RegExp(`\\s*${words(HONORIFICS)}$`, 'u');

/** Variants of a spoken name to try: as said, without "mere dost", without "bhai"/"ji". */
export function nameVariants(spoken) {
  const base = normalize(spoken);
  const variants = new Set([base]);
  const noPrefix = base.replace(PREFIX_RE, '').trim();
  variants.add(noPrefix);
  let stripped = noPrefix;
  for (let k = 0; k < 2; k++) stripped = stripped.replace(HONORIFIC_RE, '').trim();
  variants.add(stripped);
  return [...variants].filter(Boolean);
}

function maxDistance(len) {
  if (len <= 3) return 0;
  if (len <= 5) return 1;
  return 2;
}

/**
 * Finds the friend a spoken name refers to.
 * @param {string} spoken  name as recognised, e.g. "राहुल", "Rahul bhai", "golu"
 * @param {{id:string,name:string,nickname?:string|null}[]} friends
 * @returns {{status:'found',friend:object}|{status:'ambiguous',candidates:object[]}|{status:'none'}}
 */
export function matchFriend(spoken, friends) {
  const variants = nameVariants(spoken).map(phoneticKey).filter(Boolean);
  if (!variants.length || !friends.length) return { status: 'none' };

  const scored = friends.map((friend) => {
    const labels = new Set();
    for (const label of [friend.nickname, friend.name]) {
      if (!label) continue;
      labels.add(label);
      for (const part of normalize(label).split(' ')) if (part.length > 1) labels.add(part);
    }
    let best = Infinity;
    for (const label of labels) {
      const key = phoneticKey(label);
      if (!key) continue;
      for (const v of variants) {
        const d = levenshtein(v, key);
        // Fuzzy matches must at least start with the same sound ("Neha" is not "Sneha").
        if (d > 0 && v[0] !== key[0]) continue;
        if (d <= maxDistance(Math.min(v.length, key.length)) && d < best) best = d;
      }
    }
    return { friend, score: best };
  });

  const finite = scored.filter((s) => Number.isFinite(s.score));
  if (!finite.length) return { status: 'none' };
  const bestScore = Math.min(...finite.map((s) => s.score));
  const top = finite.filter((s) => s.score === bestScore).map((s) => s.friend);
  if (top.length === 1) return { status: 'found', friend: top[0] };
  return { status: 'ambiguous', candidates: top };
}

/** Display label for a friend: nickname if the user set one, else their name. */
export function friendLabel(friend) {
  return friend?.nickname || friend?.name || '';
}
