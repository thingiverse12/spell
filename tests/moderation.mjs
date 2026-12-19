// The chat filter: what must be caught, and what must not be.

import assert from 'node:assert/strict';

import { scanText, normalise, categoryLabel, chunkList, TERMS } from '../src/moderation.js';

const test = (name, fn) => {
  fn();
  console.log(`ok  ${name}`);
};

test('normalise decodes leet speak and squeezes runs', () => {
  assert.equal(normalise('F!TT@N'), 'fittan');
  assert.equal(normalise('fiiiiittan'), 'fittan');
  assert.equal(normalise('BLÅTT'), 'blatt');
});

test('ordinary chat is never flagged', () => {
  const clean = [
    'hej!',
    'Hur mår du?',
    'jag är 15 år',
    'vad heter du',
    'vi ses om sex minuter',
    'det var kul att prata',
    'jag bor i Stockholm',
    'var är du ifrån?',
    'sorry, my english is bad',
    'I am eating a cucumber',
    'jag gillar att spela gitarr',
    'hejdå, ha en bra dag',
    'jag dricker kaffe',
    'hur kul kille',
    'pension och skatt',
    'bogen och nacken',
    'kruka med blommor',
    'en klunk vatten',
    'negera påståendet',
    'rapp musik',
    'en horda av fåglar',
    'vi ses om sex minuter',
    'jag ska se på analysen',
    'jag är 15 år',
  ];
  for (const text of clean) {
    const verdict = scanText(text);
    assert.equal(verdict.flagged, false, `"${text}" should pass, matched ${verdict.matches}`);
  }
});

test('sexual words are caught, also when obfuscated', () => {
  for (const text of ['kuk', 'kuken', 'fitta', 'f!tt@n', 'f i t t a n', 'fiiiiittan', 'snoppen', 'du är kåt']) {
    const verdict = scanText(text);
    assert.equal(verdict.flagged, true, `"${text}" should be caught`);
    assert.ok(verdict.categories.includes('sexual'), `"${text}" should be sexual`);
  }
});

test('asking for nudes is caught', () => {
  for (const text of ['ta av dig', 'klä av dig', 'visa brösten', 'skicka nudes', 'skicka naket', 'take off your shirt']) {
    assert.equal(scanText(text).flagged, true, `"${text}"`);
  }
});

test('hate and threats are caught and weigh heaviest', () => {
  const hate = scanText('du är en hora');
  assert.equal(hate.flagged, true);
  assert.equal(hate.categories[0], 'hate');

  const threat = scanText('jag ska döda dig');
  assert.equal(threat.flagged, true);
  assert.ok(threat.categories.includes('threat'));

  assert.equal(scanText('i will kill you').flagged, true);
  assert.equal(scanText('våldtäkt').flagged, true);
});

test('spacing, dots and symbols do not hide a word', () => {
  for (const text of ['k.u.k', 'k-u-k', 'hor@', 'f!tt4n', 'slampa!!']) {
    assert.equal(scanText(text).flagged, true, `"${text}"`);
  }
});

test('symbols squeezed between the letters are dropped, not decoded', () => {
  // The case that started this: @ and ? must not turn into letters.
  const cases = [
    'k@?u?k',
    'k@u?k',
    'K@?U?K',
    'k@?u?k!',
    'k?u?k?',
    'k-?-u-?-k',
    'k@?u?k?e?n',
    'jag gillar din k@?u?k',
    'f@?i?t?t?a',
    'h?o?r?a',
    'n?i?g?g?e?r',
    's l a m p a',
    'b!?t?c?h',
  ];
  for (const text of cases) {
    const verdict = scanText(text);
    assert.equal(verdict.flagged, true, `"${text}" should be caught`);
  }
});

test('a letter squeezed in between the letters is caught too', () => {
  // "k.a.u.k" -> the dots are separators, the a is noise inside the word.
  for (const text of ['k.a.u.k', 'k@a@u@k', 'k a u k', 'k_u_k', 'k*a*u*k']) {
    assert.equal(scanText(text).flagged, true, `"${text}"`);
  }
});

test('words that only look like a match stay quiet', () => {
  const innocent = [
    'kruka', 'krukor', 'krukväxt', 'klunk', 'klunka', 'klunkar',
    'dricka', 'dricker', 'dricka kaffe', 'nacken', 'nacke', 'nackar',
    'grape', 'grapefrukt', 'rappen', 'rapp musik', 'bogen', 'bogsera',
    'horda', 'negera', 'negerar', 'pension', 'skruva', 'frukost',
  ];
  for (const text of innocent) {
    const verdict = scanText(text);
    assert.equal(verdict.flagged, false, `"${text}" hit ${verdict.matches}`);
  }
});

test('doubled letters, every-second letters and stray noise are caught', () => {
  const cases = [
    'kuuuk', 'ssnnoopppp', 'kaaauuuk', 'snooooppp',
    'kauak', 'sanaoapap', 'faiatataa', 'vaaagaianaa',
    'naxken', 'nakean', 'suxg mig', 'skicka naxket', 'tax av dig',
  ];
  for (const text of cases) {
    assert.equal(scanText(text).flagged, true, `"${text}" should be caught`);
  }
});

test('leet letters survive with symbols around them', () => {
  for (const text of ['k@?u?k', '@+n+u+5', 'p+0+r+r', 'f+1+t+t+@', 'f1iitt4', 'h0ra', 'd1ck', 'p0rr']) {
    assert.equal(scanText(text).flagged, true, `"${text}" should be caught`);
  }
});

test('å, ä and ö keep their dots, so the slurs still match', () => {
  for (const text of ['bög', 'bögar', 'bögen', 'röv', 'röven', 'rövhål', 'kåt', 'kåthet', 'din hora', 'horan', 'r.ö.v.h.å.l', 'kxåt']) {
    assert.equal(scanText(text).flagged, true, `"${text}" should be caught`);
  }
});

test('every word in the list is caught in plain text', () => {
  const missing = TERMS.filter((term) => !scanText(term).flagged);
  assert.deepEqual(missing, [], `missed: ${missing.join(', ')}`);
});

test('phrases are caught with noise between the words', () => {
  for (const text of ['sug mig', 'suxg mig', 'ta av dig', 't+a+ +a+v+ +d+i+g', 'kl@ av dig', 'visa brösten']) {
    assert.equal(scanText(text).flagged, true, `"${text}" should be caught`);
  }
});

test('the innocent twins of the new rules stay quiet', () => {
  const innocent = [
    'katt', 'katapult', 'katalog', 'bogen', 'bogsera', 'rovdjur', 'höra',
    'jag hör dig', 'förstånd', 'ståndpunkt', 'transaktion', 'mongodb',
    'count', 'discount', 'account', 'programmerar', 'Python', 'peacock',
    'raccoon', 'packa väskan', 'en karta över stan', 'jag ska diska tallrikarna',
    'vi ses i morgon', 'det är slut nu', 'äckel',
  ];
  for (const text of innocent) {
    const verdict = scanText(text);
    assert.equal(verdict.flagged, false, `"${text}" hit ${verdict.matches}`);
  }
});

test('chunks glue single letters back together', () => {
  assert.deepEqual(chunkList('k a u k'), ['kauk']);
  assert.deepEqual(chunkList('k.a.u.k'), ['kauk']);
  assert.deepEqual(chunkList('hej k u k'), ['hej', 'kuk']);
});

test('an empty message is not a violation', () => {
  assert.equal(scanText('').flagged, false);
  assert.equal(scanText('   ').flagged, false);
  assert.equal(scanText(null).flagged, false);
});

test('categories get a readable Swedish label', () => {
  assert.equal(categoryLabel(['hate']), 'hat');
  assert.equal(categoryLabel(['threat']), 'hot');
  assert.equal(categoryLabel(['sexual']), 'sexuellt innehåll');
});

console.log('\nmoderation ok');
