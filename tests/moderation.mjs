// The chat filter: what must be caught, and what must not be.

import assert from 'node:assert/strict';

import { scanText, normalise, categoryLabel } from '../src/moderation.js';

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
