// Text moderation for the chat.
//
// Blunt but honest: a weighted word/phrase list for Swedish and English,
// with normalisation so "f!tt@n", "f i t t a n" and "fiiiiittan" hit the same
// rule. It runs in the browser (instant feedback) and on the server (the
// server is the one that actually blocks the message), so both sides agree.

const LEET = { '0': 'o', '1': 'i', '2': 'z', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i', '€': 'e', '+': 't' };

/** Lowercase, strip Swedish diacritics, decode leetspeak, squeeze runs. */
export function normalise(text) {
  let value = String(text ?? '').toLowerCase();
  value = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  value = value.replace(/[0-9@$!€+]/g, (char) => LEET[char] ?? char);
  value = value.replace(/(.)\1{2,}/g, '$1');
  return value;
}

const compact = (value) => value.replace(/[^a-z]/g, '');
const squeeze = (value) => value.replace(/(.)\1+/g, '$1');

// Words and phrases. Swedish first, then English, because the chat is mixed.
// weight: 2 = sexual/soliciting, 3 = hate or threat.
const RULES = [
  {
    category: 'sexual',
    weight: 2,
    terms: [
      'fitta', 'fittan', 'kuk', 'kuken', 'snopp', 'snoppen', 'snippa', 'penis',
      'vagina', 'sperma', 'runka', 'runka av', 'onani', 'onera', 'porr',
      'pornografi', 'nakenbild', 'naken', 'naket', 'kåt', 'knulla', 'knullar',
      'pussy', 'dick', 'cock', 'tits', 'boobs', 'nudes', 'nude', 'cumming',
      'blowjob', 'handjob', 'horny', 'masturbat', 'onlyfans', 'porn',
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
      'hora', 'horan', 'slampa', 'neger', 'blatte', 'svartskalle', 'tattare',
      'ditt slut', 'you slut', 'din hora', 'fucking fag', 'faggot', 'nigger',
      'retard', 'tranny', 'kike', 'spic', 'chink', 'whore',
    ],
  },
  {
    category: 'threat',
    weight: 3,
    terms: [
      'döda dig', 'slå ihjäl dig', 'våldta', 'våldtäkt', 'knulla dig',
      'jag ska döda', 'jag hittar dig', 'kill you', 'rape', 'i will find you',
    ],
  },
];

const PREPARED = RULES.map((rule) => ({
  ...rule,
  prepared: rule.terms.map((term) => {
    const normalised = normalise(term);
    return {
      term,
      plain: compact(normalised),
      squeezed: compact(squeeze(normalised)),
    };
  }),
}));

/**
 * @returns {{flagged: boolean, score: number, categories: string[], matches: string[]}}
 */
export function scanText(text) {
  const raw = String(text ?? '');
  const normalised = normalise(raw);
  const plain = compact(normalised);
  const squeezed = compact(squeeze(normalised));
  const categories = new Set();
  const matches = [];
  let score = 0;

  if (!plain) return { flagged: false, score: 0, categories: [], matches: [] };

  for (const rule of PREPARED) {
    for (const entry of rule.prepared) {
      if (!entry.plain) continue;
      const hit = plain.includes(entry.plain) || squeezed.includes(entry.squeezed);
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
