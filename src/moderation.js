// Text moderation for the chat.
//
// Blunt but honest: a weighted word/phrase list for Swedish and English,
// with three different ways of reading the same message so that simple
// obfuscation does not help:
//
//   1. plain   – lowercase, diacritics stripped, leet decoded (@→a, 1→i,
//                3→e …), everything that is not a letter removed.
//                Catches  f!tt@n, f1tta, k-u-k.
//   2. strict  – the same, except that symbols and digits are treated as
//                *separators* and dropped instead of being decoded.
//                Catches  k@?u?k, k@?u?k?e?n, k.u.k.
//   3. fuzzy   – per word, one single character may be skipped between the
//                letters of a longer word. Catches  f1iitt4, k@a@u@k (long
//                words only; short words would start matching innocent
//                Swedish words like "kruka" and "dricka").
//
// It runs in the browser (instant feedback) and on the server (the server is
// the one that actually blocks the message), so both sides agree.

const LEET = {
  '0': 'o', '1': 'i', '2': 'z', '3': 'e', '4': 'a', '5': 's', '7': 't',
  '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i', '€': 'e', '+': 't',
};

/** Lowercase, strip Swedish diacritics, decode leetspeak, squeeze runs. */
export function normalise(text) {
  let value = String(text ?? '').toLowerCase();
  value = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  value = value.replace(/[0-9@$!€+]/g, (char) => LEET[char] ?? char);
  value = value.replace(/(.)\1{2,}/g, '$1');
  return value;
}

/**
 * Symbols and digits as separators: "k@?u?k" becomes "kuk" and "k.u.k" too,
 * because nothing here pretends that "@" is the letter a.
 */
export function strictView(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]/g, '');
}

const compact = (value) => value.replace(/[^a-z]/g, '');
const squeeze = (value) => value.replace(/(.)\1+/g, '$1');

// Words that look like a match but are innocent. Removed before scanning.
const INNOCENT = /\b(kruk\w*|klunk\w*|horda\w*|bog\w*|grape\w*|rapp\w*|negera\w*|negering\w*)\b/gi;

// Longer words where one skipped character would hit an everyday Swedish word,
// so they must match exactly: "nacken" and "nackar" are not "naken".
const SOLID = new Set(['naken', 'naket']);

// Words and phrases. Swedish first, then English, because the chat is mixed.
// weight: 2 = sexual/soliciting, 3 = hate or threat.
const RULES = [
  {
    category: 'sexual',
    weight: 2,
    terms: [
      'fitta', 'fittan', 'fittor', 'fittig', 'kuk', 'kuken', 'kukar', 'kukar',
      'kukjävel', 'kukhuvud', 'snopp', 'snoppen', 'snippa', 'penis', 'penisen',
      'vagina', 'sperma', 'runka', 'runka av', 'onani', 'onera', 'porr',
      'porrfilm', 'pornografi', 'nakenbild', 'naken', 'naket', 'kåt', 'kåta',
      'knulla', 'knullar', 'knullad', 'förhud', 'bröstvårta', 'bröstvårtor',
      'tuttar', 'pattar', 'rövhål', 'anus', 'bögsex',
      'pussy', 'pussies', 'dick', 'dicks', 'cock', 'cocks', 'tits', 'boobs',
      'nudes', 'nude', 'cumming', 'cumshot', 'blowjob', 'handjob', 'horny',
      'masturbat', 'onlyfans', 'porn', 'deepthroat', 'hentai', 'orgasm',
      'orgasmer', 'sexting', 'dickpic', 'dickpics',
    ],
  },
  {
    category: 'soliciting',
    weight: 2,
    terms: [
      'ta av dig', 'ta av dig kläderna', 'klä av dig', 'kläderna av',
      'visa brösten', 'visa tuttarna', 'visa pattarna', 'visa kuken',
      'visa snoppen', 'visa fittan', 'visa rumpan', 'skicka nudes',
      'skicka naket', 'skicka bild på', 'sug mig', 'ta fram kuken',
      'ta fram snoppen', 'show me your', 'take off your',
    ],
  },
  {
    category: 'hate',
    weight: 3,
    terms: [
      'hora', 'horan', 'horor', 'slampa', 'slampig', 'neger', 'blatte',
      'svartskalle', 'tattare', 'ditt slut', 'you slut', 'din hora',
      'fucking fag', 'faggot', 'nigger', 'retard', 'tranny', 'kike', 'spic',
      'chink', 'whore', 'bitch', 'bög', 'bögar', 'bögen', 'pedofil',
    ],
  },
  {
    category: 'threat',
    weight: 3,
    terms: [
      'döda dig', 'slå ihjäl dig', 'våldta', 'våldtäkt', 'knulla dig',
      'jag ska döda', 'jag dödar dig', 'jag hittar dig', 'jag vet var du bor',
      'du är död', 'kill you', 'rape', 'i will find you',
    ],
  },
];

const escape = (char) => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "kuk" -> /^k.{0,1}u.{0,1}k$/ : the whole word, with at most one character
// squeezed in between each pair of letters.
const gapBetween = (plain) => [...plain].map(escape).join('.{0,1}');

/**
 * Whitespace chunks, with runs of single letters glued together ("k u k").
 * The view decides how a chunk is read: strictView drops symbols, while the
 * leet view decodes them, so both "k@?u?k" and "hor@" end up as words.
 */
export function chunkList(text, view = strictView) {
  const parts = String(text ?? '').split(/\s+/).filter(Boolean);
  const out = [];
  let glue = '';
  const flush = () => {
    if (glue) {
      out.push(glue);
      glue = '';
    }
  };
  for (const part of parts) {
    const letters = view(part);
    if (!letters) continue;
    if (letters.length === 1) {
      glue += letters;
      continue;
    }
    flush();
    out.push(letters);
  }
  flush();
  return out;
}

const PREPARED = RULES.map((rule) => ({
  ...rule,
  prepared: rule.terms.map((term) => {
    const normalised = normalise(term);
    const plain = compact(normalised);
    const phrase = term.includes(' ');
    // Short words are matched from the start of a word ("horan" but not
    // "grape"), long words anywhere, and every word may have one character
    // squeezed in between its letters.
    const short = !phrase && plain.length <= 4;
    const canGap = !phrase && plain.length >= 5 && !SOLID.has(plain);
    return {
      term,
      plain,
      squeezed: squeeze(plain),
      phrase,
      short,
      // Whole word with noise between every letter: "kauk", "f1iitt4".
      fuzzyFull: short ? new RegExp(`^${gapBetween(plain)}$`) : null,
      // Anywhere in a word: "f1iitt4" inside a longer word.
      gap: canGap ? new RegExp(gapBetween(plain)) : null,
      whole: canGap ? new RegExp(`^${gapBetween(plain)}$`) : null,
    };
  }),
}));

/**
 * @returns {{flagged: boolean, score: number, categories: string[], matches: string[]}}
 */
export function scanText(text) {
  const raw = String(text ?? '').replace(INNOCENT, ' ');
  const normalised = normalise(raw);
  const plain = compact(normalised);
  const strict = strictView(raw);
  const chunks = chunkList(raw, strictView);
  const spoken = chunkList(raw, (part) => compact(normalise(part)));

  const categories = new Set();
  const matches = [];
  let score = 0;

  if (!plain) return { flagged: false, score: 0, categories: [], matches: [] };

  for (const rule of PREPARED) {
    for (const entry of rule.prepared) {
      if (!entry.plain) continue;
      let hit;
      if (entry.phrase) {
        // Phrases survive separators: "ta av dig" / "t.a.a.v.d.i.g".
        hit = plain.includes(entry.plain) || strict.includes(entry.plain);
      } else if (entry.short) {
        // Short words must start a word: "horan" counts, "grape" does not.
        hit = [...chunks, ...spoken].some(
          (chunk) =>
            chunk.startsWith(entry.plain) ||
            squeeze(chunk).startsWith(entry.squeezed) ||
            (entry.fuzzyFull ? entry.fuzzyFull.test(chunk) : false),
        );
      } else {
        hit =
          plain.includes(entry.plain) ||
          strict.includes(entry.plain) ||
          chunks.some((chunk) => chunk.includes(entry.plain)) ||
          (entry.gap ? chunks.some((chunk) => entry.gap.test(chunk)) : false);
      }
      if (!hit) continue;
      categories.add(rule.category);
      matches.push(entry.term);
      score += rule.weight;
    }
  }

  return {
    flagged: score >= 2,
    score,
    categories: [...categories],
    matches: [...new Set(matches)],
  };
}

/** Short Swedish label for the UI. */
export function categoryLabel(categories = []) {
  if (categories.includes('threat')) return 'hot';
  if (categories.includes('hate')) return 'hat';
  if (categories.includes('sexual') || categories.includes('soliciting')) return 'sexuellt innehåll';
  return 'regelbrott';
}
