// Text moderation for the chat.
//
// A weighted word/phrase list for Swedish and English, read through several
// normalisations so that simple obfuscation does not help:
//
//   1. plain  – lowercase, diacritics stripped, leet decoded (@→a, 1→i,
//               3→e …), everything that is not a letter removed.
//               Catches  f!tt@n, f1tta, k-u-k.
//   2. strict – the same, except that symbols and digits are separators and
//               are dropped instead of decoded.  Catches  k@?u?k, k.u.k.
//   3. words  – every whitespace chunk becomes a small stream of letters,
//               where a digit/symbol with a leet meaning is an *optional*
//               letter. Runs of single letters are glued back together, and a
//               dynamic-programming match lets one stray letter sneak in
//               between the letters of a word. Catches "k.a.u.k", "k a u k",
//               "k@a@u@k", "f1iitt4", "kuuuk".
//
// Short words must match a whole word (or start one), so "grape" is not
// "rape" and "kruka" is not "kuk". A small innocent list removes everyday
// Swedish words that would otherwise look like a hit.
//
// It runs in the browser (instant feedback) and on the server (the server is
// the one that actually blocks the message), so both sides agree.

const LEET = {
  '0': 'o', '1': 'i', '2': 'z', '3': 'e', '4': 'a', '5': 's', '7': 't',
  '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i', '€': 'e', '+': 't',
};

const NOISE_BUDGET = 1; // how many stray letters may sit inside a word

const fold = (text) =>
  String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Lowercase, strip Swedish diacritics, decode leetspeak, squeeze runs. */
export function normalise(text) {
  let value = fold(text);
  value = value.replace(/[0-9@$!€+]/g, (char) => LEET[char] ?? char);
  value = value.replace(/(.)\1{2,}/g, '$1');
  return value;
}

/**
 * Symbols and digits as separators: "k@?u?k" becomes "kuk" and "k.u.k" too,
 * because nothing here pretends that "@" is the letter a.
 */
export function strictView(text) {
  return fold(text).replace(/[^a-z]/g, '');
}

const compact = (value) => value.replace(/[^a-z]/g, '');
const squeeze = (value) => value.replace(/(.)\1+/g, '$1');

// Ordinary words that would otherwise look like a match. Removed first.
const INNOCENT_WORDS = [
  'kruk\\w*', 'klunk\\w*', 'horda\\w*', 'grape\\w*', 'scrape\\w*',
  'drape\\w*', 'cocktail\\w*', 'peacock\\w*', 'raccoon\\w*', 'rapp\\w*',
  'count\\w*', 'account\\w*', 'discount\\w*', 'encounter\\w*',
  'negera\\w*', 'negering\\w*', 'pakistan\\w*', 'spice\\w*', 'spicy',
  'cumin', 'cucumber\\w*', 'fagott\\w*', 'bog\\w*', 'kata\\w*', 'hör\\w*',
  'nack\\w*', 'peninsula\\w*',
];
const INNOCENT = new RegExp('\\b(' + INNOCENT_WORDS.join('|') + ')\\b', 'gi');

// Words that must match exactly, without the noise budget. ("nacken" is kept
// out by the innocent list instead, so that "naxken" still reads as "naken".)
const SOLID = new Set();

// Short words with å/ä/ö are matched with the dots intact: folded, "bög"
// becomes "bog" and would hit "bogen" and "bogsera". Their INNOCENT twins are
// listed separately instead.
const ACCENTED = new Set([
  'bög', 'bögar', 'bögen', 'röv', 'röven', 'rövhål', 'kåt', 'kåta', 'kåthet',
  'hora', 'horan', 'horor', 'stånd',
]);

// Folding these would hit ordinary words ("diska t..." -> "kåta").
const ACCENT_STRICT = new Set(['bög', 'röv', 'kåt', 'kåta', 'stånd']);

// Words that only count on their own: "förstånd" is not "stånd", and a
// database is not a slur.
const WHOLE_ONLY = new Set(['stånd', 'transa', 'mongo']);

// weight: 2 = sexual / soliciting / insult, 3 = hate or threat.
const RULES = [
  {
    category: 'sexual',
    weight: 2,
    terms: [
      // kroppsdelar
      'kuk', 'kuken', 'kukar', 'kukarna', 'kukjävel', 'kukhuvud', 'kukhuve',
      'snopp', 'snoppen', 'snoppar', 'pillesnopp', 'penis', 'penisen',
      'penisar', 'förhud', 'fitta', 'fittan', 'fittor',
      'fittig', 'snippa', 'snippan', 'vagina', 'vulva', 'klitoris',
      'clitoris', 'blygdläppar', 'mutta', 'anus', 'rövhål', 'röven', 'röv',
      'rumpa', 'rumpan', 'pattar', 'pattarna', 'tuttar', 'bröstvårta',
      'bröstvårtor', 'erektion', 'stånd', 'kåt', 'kåta', 'kåthet',
      // akter
      'knulla', 'knullar', 'knullade', 'knull', 'runk', 'runka', 'runkar',
      'runkade', 'runka av', 'onanera', 'onanerar', 'onani', 'oralsex',
      'analsex', 'avsugning', 'sug min kuk', 'sug av mig', 'suga av',
      'sperma', 'gruppsex', 'gangbang',
      // nakenhet och porr
      'porr', 'porrfilm', 'porrsida', 'porrsidor', 'pornografi', 'naken',
      'naket', 'nakenbild', 'nakenbilder', 'nakenchatt', 'penisbild',
      'penisbilder',
      // engelska
      'pussy', 'pussies', 'dick', 'dicks', 'cock', 'cocks', 'tits', 'boobs',
      'nudes', 'nude', 'cum', 'cumming', 'cumshot', 'blowjob', 'handjob',
      'horny', 'masturbat', 'onlyfans', 'porn', 'pornhub', 'nsfw',
      'deepthroat', 'hentai', 'orgasm', 'orgasmer', 'orgy', 'orgier',
      'sexting', 'dickpic', 'dickpics', 'buttplug', 'shemale', 'creampie',
      'milf', 'threesome',
    ],
  },
  {
    category: 'soliciting',
    weight: 2,
    terms: [
      'ta av dig', 'ta av dig kläderna', 'klä av dig', 'kläderna av',
      'visa brösten', 'visa tuttarna', 'visa pattarna', 'visa kuken',
      'visa snoppen', 'visa fittan', 'visa rumpan', 'skicka nudes',
      'sug mig', 'suga min', 'skicka naket', 'skicka bild på', 'ta fram kuken',
      'ta fram snoppen',
      'show me your', 'take off your',
    ],
  },
  {
    category: 'hate',
    weight: 3,
    terms: [
      'hora', 'horan', 'horor', 'horkarl', 'slampa', 'slampig', 'slyna',
      'luder', 'fnask', 'sköka', 'neger', 'nigger', 'nigga', 'blatte',
      'svartskalle', 'tattare', 'bög', 'bögar', 'bögen', 'fjolla',
      'efterbliven', 'mongolid', 'retard', 'pedofil', 'pedofilen',
      'pedophile', 'fucking fag', 'faggot', 'tranny', 'kike', 'spic',
      'chink', 'coon', 'gook', 'wetback', 'raghead', 'towelhead', 'paki',
      'whore', 'bitch', 'bastard', 'cunt', 'twat', 'wanker', 'transa',
      'mongo',
      'ditt slut', 'you slut', 'din hora',
    ],
  },
  {
    category: 'threat',
    weight: 3,
    terms: [
      'döda dig', 'slå ihjäl dig', 'våldta', 'våldtäkt', 'knulla dig',
      'jag ska döda', 'jag dödar dig', 'jag hittar dig', 'jag vet var du bor',
      'jag vet vart du bor', 'du är död', 'jag ska slå dig',
      'skär halsen av dig', 'misshandla dig', 'jag kommer döda dig',
      'döda din familj', 'kill you', 'i will kill you', 'rape',
      'i will find you', 'jerk off', 'jack off',
    ],
  },
];

/** Every word the filter knows about, for tests and for the README. */
export const TERMS = RULES.flatMap((rule) => rule.terms);



/**
 * One whitespace chunk as a stream of letters. A digit or symbol with a leet
 * meaning becomes an *optional* letter: "k@?u?k" is k, (a?), u, k, so the @
 * can be read as "a" or ignored.
 */
function streamOf(part) {
  const tokens = [];
  for (const char of fold(part)) {
    if (char >= 'a' && char <= 'z') tokens.push({ ch: char, optional: false });
    else if (LEET[char]) tokens.push({ ch: LEET[char], optional: true });
    // everything else is a free separator
  }

  // Keep at most two of the same letter in a row, like normalise() does.
  const out = [];
  for (const token of tokens) {
    const last = out[out.length - 1];
    const same = last && !last.optional && !token.optional && last.ch === token.ch;
    if (same && last.run >= 2) continue;
    out.push({ ch: token.ch, optional: token.optional, run: same ? last.run + 1 : 1 });
  }
  return out;
}

function chunkStreams(text) {
  const parts = String(text ?? '').split(/\s+/).filter(Boolean);
  const out = [];
  let glue = [];
  const flush = () => {
    if (glue.length) out.push(glue);
    glue = [];
  };

  for (const part of parts) {
    const tokens = streamOf(part);
    if (!tokens.length) continue;
    const required = tokens.filter((token) => !token.optional).length;
    // Single letters ("k a u k") are glued back into one word.
    if (required <= 1) {
      glue.push(...tokens);
      continue;
    }
    flush();
    out.push(tokens);
  }
  flush();

  // A letter between *every* letter ("naxakxen") hides the word in every
  // second character, so read those words too. The runs are collapsed first
  // when the noise is the same as a letter in the word ("vaaagaianaa"), so
  // the plain letters are read as well.
  const decimate = (value) => {
    const letters = [...value];
    return [
      letters.filter((_, index) => index % 2 === 0),
      letters.filter((_, index) => index % 2 === 1),
    ];
  };
  const asTokens = (letters) => [...letters].map((ch) => ({ ch, optional: false, run: 1 }));

  for (const tokens of [...out]) {
    if (tokens.length < 5) continue;
    for (const half of decimate(tokens.filter((token) => !token.optional))) {
      if (half.length >= 3) out.push(half);
    }
  }

  for (const part of parts) {
    const letters = fold(part).replace(/[^a-z]/g, '');
    if (letters.length < 5) continue;
    for (const half of decimate(letters)) {
      if (half.length >= 3) out.push(asTokens(half));
    }
  }

  return out;
}

/** Whole words with punctuation removed, but å/ä/ö kept. */
function accentWords(text) {
  const parts = String(text ?? '')
    .toLowerCase()
    .split(/\s+/)
    .map((part) =>
      part
        .replace(/[0-9@$!€]/g, (char) => LEET[char] ?? char)
        .replace(/[^a-zåäö]/g, ''),
    );

  // "h o r a" and "h.0.r.a" are the same word: runs of single letters are
  // glued together, and punctuation-only chunks are stepped over.
  const out = [];
  let glue = '';
  for (const part of parts) {
    if (!part) {
      if (glue) continue;
      continue;
    }
    if (part.length === 1) {
      glue += part;
      continue;
    }
    if (glue) out.push(glue);
    glue = '';
    out.push(part);
  }
  if (glue) out.push(glue);
  return out;
}

const requiredCount = (tokens) =>
  tokens.reduce((count, token) => count + (token.optional ? 0 : 1), 0);

/**
 * Can `term` be found in a word, where optional (leet) letters may be read as
 * their letter or skipped, and at most `budget` stray letters may sit inside
 * the word? With `whole` the match must cover the entire word.
 */
function matches(tokens, term, { budget = NOISE_BUDGET, whole = true } = {}) {
  const m = term.length;
  const n = tokens.length;
  if (m === 0 || n === 0) return false;

  const INF = 255;
  const width = n + 1;
  const dp = new Uint8Array((m + 1) * width).fill(INF);
  dp[0] = 0;
  if (!whole) for (let j = 1; j <= n; j++) dp[j] = 0;

  for (let j = 0; j < n; j++) {
    const token = tokens[j];
    for (let i = 0; i <= m; i++) {
      const cost = dp[i * width + j];
      if (cost > budget) continue;

      // Free skips: optional leet letters anywhere, and anything before or
      // after the match when we are only looking for a piece of a longer word.
      const freeSkip = token.optional || (!whole && (i === 0 || i === m));
      if (freeSkip && cost < dp[i * width + j + 1]) {
        dp[i * width + j + 1] = cost;
      }
      if (i === m) {
        if (!whole && cost < dp[m * width + j + 1]) dp[m * width + j + 1] = cost;
        continue;
      }
      if (token.ch === term[i]) {
        if (cost < dp[(i + 1) * width + j + 1]) dp[(i + 1) * width + j + 1] = cost;
      } else if (!token.optional && i > 0 && cost + 1 <= budget) {
        // A stray letter inside the word. Never before the first letter, so
        // that "grape" cannot become "rape".
        if (cost + 1 < dp[i * width + j + 1]) dp[i * width + j + 1] = cost + 1;
      }
    }
  }

  if (whole) return dp[m * width + n] <= budget;
  for (let j = 0; j <= n; j++) if (dp[m * width + j] <= budget) return true;
  return false;
}

const PREPARED = RULES.map((rule) => ({
  ...rule,
  prepared: rule.terms.map((term) => {
    const normalised = normalise(term);
    const plain = compact(normalised);
    const phrase = term.includes(' ');
    const short = !phrase && plain.length <= 4;
    return {
      term,
      plain,
      squeezed: squeeze(plain),
      phrase,
      short,
      // Words that must match exactly, with no stray letters at all.
      budget: SOLID.has(plain) ? 0 : NOISE_BUDGET,
      // å/ä/ö words keep their dots and match a whole word, so that "bög"
      // never turns into "bogen" and "hora" never into "höra".
      accent: ACCENTED.has(term) ? term : null,
      // Three-letter å/ä/ö words are too short to fold safely, so they only
      // match with their dots intact.
      // "diska tallrikarna" reads as "kata" once folded, so the short
      // å/ä/ö words only ever match with their dots intact.
      accentOnly: ACCENT_STRICT.has(term),
      wholeOnly: WHOLE_ONLY.has(term),
      words: phrase
        ? term.split(/\s+/).map((word) => ({
            plain: compact(normalise(word)),
            squeezed: squeeze(compact(normalise(word))),
            short: true,
            budget: NOISE_BUDGET,
          }))
        : null,
    };
  }),
}));

/**
 * Whitespace chunks in their strict form, with runs of single letters glued
 * together ("k u k" -> ["kuk"]).
 */
export function chunkList(text, view = strictView) {
  const parts = String(text ?? '').split(/\s+/).filter(Boolean);
  const out = [];
  let glue = '';
  const flush = () => {
    if (glue) out.push(glue);
    glue = '';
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

/**
 * @returns {{flagged: boolean, score: number, categories: string[], matches: string[]}}
 */
export function scanText(text) {
  const raw = String(text ?? '').replace(INNOCENT, ' ');
  const accentChunks = accentWords(raw);
  const normalised = normalise(raw);
  const plain = compact(normalised);
  const strict = strictView(raw);
  const chunks = chunkStreams(raw);
  const view = { plain, strict, chunks };

  const categories = new Set();
  const matches = [];
  let score = 0;

  if (!plain) return { flagged: false, score: 0, categories: [], matches: [] };

  for (const rule of PREPARED) {
    for (const entry of rule.prepared) {
      if (!entry.plain) continue;
      let hit;
      if (entry.accent) {
        // "r.ö.v.h.å.l" is still "rövhål"; the dots stay out of the way.
        const accented = accentChunks.some((word) => accentHit(word, entry));
        hit = accented || (!entry.accentOnly && wordHit(view, entry));
      } else if (entry.phrase) {
        // Phrases survive separators ("t.a.a.v.d.i.g") and noise letters
        // ("suxg mig").
        hit =
          plain.includes(entry.plain) ||
          strict.includes(entry.plain) ||
          phraseHit(chunks, entry);
      } else {
        hit = wordHit(view, entry);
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

function wordHit(view, entry) {
  if (entry.wholeOnly) return view.chunks.some((tokens) => chunkHit(tokens, entry));
  return (
    view.plain.includes(entry.plain) ||
    view.strict.includes(entry.plain) ||
    view.chunks.some((tokens) => chunkHit(tokens, entry))
  );
}

/**
 * The å/ä/ö words, with their dots intact: "bög", "bögar", "r.ö.v.h.å.l" and
 * "kxåt" all land here, while "bogen", "rovdjur" and "höra" do not. A stray
 * letter is only forgiven when there is one, so the bare word "rov" stays
 * readable as Swedish.
 */
function accentHit(word, entry) {
  const term = entry.accent;
  // "kaåat" hides "kåt" in every second letter.
  const forms = [word];
  if (word.length >= 5) {
    const letters = [...word];
    forms.push(letters.filter((_, index) => index % 2 === 0).join(''));
    forms.push(letters.filter((_, index) => index % 2 === 1).join(''));
  }

  return forms.some((form) => {
    if (!entry.wholeOnly && form.startsWith(term)) return true;
    if (squeeze(form) === squeeze(term)) return true;
    if (form.length <= term.length) return false;
    const tokens = [...form].map((ch) => ({ ch, optional: false }));
    return matches(tokens, term, { budget: 1, whole: true });
  });
}

/** Does this chunk read as the word, nothing before or after it? */
function exactHit(tokens, word) {
  const letters = chunkText(tokens, false);
  if (letters === word.plain) return true;
  if (squeeze(letters) === word.squeezed) return true;
  // Optional (leet) tokens count too: "5+u+9+" is three letters and a lot of
  // plus signs, not two letters.
  if (tokens.length < word.plain.length) return false;
  return matches(tokens, word.plain, { budget: word.budget ?? NOISE_BUDGET, whole: true });
}

/** The words of a phrase, in order, across whitespace chunks. */
function phraseHit(chunks, entry) {
  const words = entry.words;
  if (!words || !words.length) return false;
  if (chunks.some((tokens) => exactHit(tokens, entry))) return true;

  // The whole message, letters only: "k+l+ä+ +@+v+ +d+1+9" still reads
  // "klä av dig" once the plus signs are allowed to be nothing.
  const all = chunks.flat();
  if (all.length) {
    if (matches(all, entry.plain, { budget: 0, whole: false })) return true;
    // "taaa aaava adaiag": every letter followed by noise.
    const letters = all.map((token) => token.ch);
    for (const half of [letters.filter((_, i) => i % 2 === 0), letters.filter((_, i) => i % 2 === 1)]) {
      const tokens = half.map((ch) => ({ ch, optional: false }));
      if (tokens.length >= entry.plain.length && matches(tokens, entry.plain, { budget: 0, whole: true })) {
        return true;
      }
    }
  }

  // Walk the chunks in order: a word of the phrase may carry a stray letter,
  // and a one or two letter lump between the words is just noise.
  let at = 0;
  for (const tokens of chunks) {
    if (at >= words.length) return true;
    if (looseHit(tokens, words[at])) {
      at += 1;
      continue;
    }
    if (at > 0 && chunkText(tokens).length <= 2) continue;
    if (at > 0) at = 0;
  }
  return at >= words.length;
}

/** A phrase word inside a chunk, allowing one stray letter either side. */
function looseHit(tokens, word) {
  if (exactHit(tokens, word)) return true;
  const letters = chunkText(tokens, false);
  if (letters.length - word.plain.length > 2) return false;
  return matches(tokens, word.plain, { budget: word.budget ?? NOISE_BUDGET, whole: false });
}

/** Collapse runs of the same letter: "kaaauuuk" -> "kauk". */
function dedupe(tokens) {
  const out = [];
  for (const token of tokens) {
    const last = out[out.length - 1];
    if (last && !last.optional && !token.optional && last.ch === token.ch) continue;
    out.push(token);
  }
  return out;
}

function chunkHit(tokens, entry) {
  if (rawChunkHit(tokens, entry)) return true;
  const shorter = dedupe(tokens);
  return shorter.length !== tokens.length && rawChunkHit(shorter, entry);
}

function rawChunkHit(tokens, entry) {
  const required = requiredCount(tokens);
  const letters = chunkText(tokens, false);
  // "horan", "kuken", "snoppen" – the word starts with the term.
  if (!entry.wholeOnly && letters.startsWith(entry.plain)) return true;
  // Doubled letters collapse: "kuuuk" and "ssnnoopppp".
  if (squeeze(letters) === entry.squeezed) return true;
  if (entry.wholeOnly) {
    return (
      tokens.length >= entry.plain.length &&
      matches(tokens, entry.plain, { budget: entry.budget, whole: true })
    );
  }
  if (entry.short) {
    // Otherwise the whole word, with at most one stray letter inside it.
    if (required > entry.plain.length + entry.budget) return false;
    if (tokens.length < entry.plain.length) return false;
    return matches(tokens, entry.plain, { budget: entry.budget, whole: true });
  }
  if (tokens.length < entry.plain.length) return false;
  return matches(tokens, entry.plain, { budget: entry.budget, whole: false });
}

/** The required letters of a stream. Squeezed: "k u u u k" -> "kuk". */
function chunkText(tokens, squeezed = true) {
  const letters = tokens.filter((token) => !token.optional).map((token) => token.ch).join('');
  return squeezed ? squeeze(letters) : letters;
}

/** Short Swedish label for the UI. */
export function categoryLabel(categories = []) {
  if (categories.includes('threat')) return 'hot';
  if (categories.includes('hate')) return 'hat';
  if (categories.includes('sexual') || categories.includes('soliciting')) return 'sexuellt innehåll';
  return 'regelbrott';
}
