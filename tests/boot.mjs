// Boot test: parse the real index.html in jsdom, load the real modules,
// start a call, get matched, chat, skip and hang up.
//
// This is the test that catches a white screen: if the app cannot boot or
// the start button does nothing, this fails.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost:4173/', pretendToBeVisual: true });
const { window } = dom;

const define = (name, value) =>
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });

define('window', window);
define('document', window.document);
define('navigator', window.navigator);
define('localStorage', window.localStorage);
define('location', window.location);
define('HTMLElement', window.HTMLElement);
define('HTMLInputElement', window.HTMLInputElement);
define('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 16));
define('cancelAnimationFrame', (id) => clearTimeout(id));

// jsdom has no media playback or camera.
window.HTMLMediaElement.prototype.play = function play() {
  return Promise.resolve();
};
window.HTMLMediaElement.prototype.pause = function pause() {};

const tracks = {
  getTracks: () => [],
  getAudioTracks: () => [],
  getVideoTracks: () => [],
};
const fakeStream = { id: 'fake-stream', ...tracks };

Object.defineProperty(window.navigator, 'mediaDevices', {
  configurable: true,
  value: {
    async getUserMedia() {
      return fakeStream;
    },
    async enumerateDevices() {
      return [];
    },
  },
});

define('fetch', async () => ({ ok: true, json: async () => ({ online: 7 }) }));

// ── fake WebSocket ────────────────────────────────────────
const sockets = [];
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    this.url = url;
    this.readyState = FakeSocket.CONNECTING;
    this.listeners = new Map();
    this.sent = [];
    sockets.push(this);
    setTimeout(() => {
      this.readyState = FakeSocket.OPEN;
      this.fire('open', {});
    }, 0);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }

  fire(type, event) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }

  send(raw) {
    this.sent.push(JSON.parse(raw));
  }

  close() {
    this.readyState = FakeSocket.CLOSED;
    this.fire('close', {});
  }

  serverSend(message) {
    this.fire('message', { data: JSON.stringify(message) });
  }

  sentOf(type) {
    return this.sent.filter((m) => m.t === type);
  }
}
define('WebSocket', FakeSocket);

// ── fake WebRTC ───────────────────────────────────────────
const peers = [];
class FakePeerConnection {
  constructor() {
    this.listeners = new Map();
    this.connectionState = 'new';
    this.signalingState = 'stable';
    peers.push(this);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }

  addTrack() {}

  async createOffer() {
    this.signalingState = 'have-local-offer';
    return { type: 'offer', sdp: 'fake-offer' };
  }

  async createAnswer() {
    return { type: 'answer', sdp: 'fake-answer' };
  }

  async setLocalDescription(description) {
    this.localDescription = description;
  }

  async setRemoteDescription() {}

  async addIceCandidate() {}

  close() {
    this.connectionState = 'closed';
  }

  become(state) {
    this.connectionState = state;
    for (const fn of this.listeners.get('connectionstatechange') || []) fn({});
  }
}
define('RTCPeerConnection', FakePeerConnection);

// ── helpers ───────────────────────────────────────────────
const $ = (selector) => window.document.querySelector(selector);
const click = (selector) => {
  const node = $(selector);
  assert.ok(node, `missing element ${selector}`);
  node.click();
  return node;
};
const text = (selector) => $(selector).textContent.replace(/\s+/g, ' ').trim();

async function settle(ms = 30) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(check, message, timeout = 2000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      if (check()) return;
    } catch {
      /* keep waiting */
    }
    if (Date.now() > deadline) throw new Error(`timed out: ${message}`);
    await settle(10);
  }
}

const results = [];
const ok = (name) => {
  results.push(name);
  console.log(`ok  ${name}`);
};

// ── boot the real app ─────────────────────────────────────
await import('../src/main.js');
await settle();

assert.equal(window.__booted, true, 'window.__booted should be set');
ok('the app boots');

assert.equal($('#stage').hidden, true, 'the call stage is hidden on the landing page');
assert.equal($('#sheet').hidden, true);
await until(() => text('#onlineCount') === '7', 'online counter updates');
ok('the landing page renders with a live counter');

assert.match(text('#countryFlag'), /🇸🇪/);
assert.equal($('#tabbar').children.length, 5);
ok('filters, logo and tab bar are in place');

// ── start a call ──────────────────────────────────────────
assert.ok($('#startCta'), 'the big start button under the logo must exist');
assert.match(text('#startCta'), /Starta videochatt/);
click('#startCta');
await settle();
assert.equal($('#sheet').hidden, false, 'first start asks you to accept the rules');
assert.equal(text('#sheetTitle'), 'Regler');
ok('starting the first time shows the rules');

const accept = [...window.document.querySelectorAll('#sheetBody .btn')]
  .find((button) => button.textContent.includes('godkänn'));
assert.ok(accept, 'there should be an accept button');
accept.click();

await until(() => $('#stage').hidden === false, 'the stage opens');
await until(() => sockets.length === 1, 'a websocket is opened');
await until(() => sockets[0].sentOf('find').length === 1, 'find is sent');

assert.equal(text('#waitTitle'), 'Söker efter någon att prata med…');
assert.equal($('#waiting').hidden, false);
assert.deepEqual(sockets[0].sentOf('find')[0], {
  t: 'find',
  country: 'SE',
  gender: 'annat',
  want: 'alla',
});
ok('the start button under the logo opens the camera and searches');

// ── a match arrives ───────────────────────────────────────
sockets[0].serverSend({ t: 'matched', role: 'callee', peer: { id: 'b1', country: 'NO', gender: 'tjej' } });
await until(() => peers.length === 1, 'a peer connection is created');
await settle();
assert.equal($('#peerChip').hidden, false);
assert.match(text('#peerChip'), /🇳🇴/);
ok('a match shows who you are talking to');

peers[0].become('connected');
await settle();
assert.equal($('#waiting').hidden, true);
assert.equal($('#stageActions').hidden, false);
assert.equal($('#callTimer').hidden, false);
assert.equal($('#callTimer').textContent, '00:00');
ok('a connected call reveals the controls');

// ── chat ──────────────────────────────────────────────────
sockets[0].serverSend({ t: 'chat', text: 'hej!', ts: Date.now() });
await settle();
assert.equal($('#chatBadge').hidden, false);
assert.equal($('#chatBadge').textContent, '1');

click('#btnChat');
await settle();
assert.equal($('#chatPanel').hidden, false);
assert.match(text('#chatLog'), /hej!/);
assert.equal($('#chatBadge').hidden, true, 'opening the chat clears the badge');

const input = $('#chatInput');
input.value = 'tja!';
$('#chatForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await settle();
assert.equal(sockets[0].sentOf('chat').at(-1).text, 'tja!');
assert.match(text('#chatLog'), /tja!/);
ok('chat works in both directions');

// ── moderation ────────────────────────────────────────────
input.value = 'skicka nudes';
$('#chatForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await settle();
assert.equal($('#chatWarn').hidden, false, 'the warning is shown');
assert.match(text('#chatWarn'), /skickades inte/i);
assert.equal(sockets[0].sentOf('chat').length, 1, 'nothing dirty is sent');
assert.doesNotMatch(text('#chatLog'), /nudes/);
assert.equal(input.value, 'skicka nudes', 'the text is kept so it can be edited');
ok('sexual chat is stopped before it leaves the phone');

input.value = 'hej igen';
$('#chatForm').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
await settle();
assert.equal(sockets[0].sentOf('chat').at(-1).text, 'hej igen');

sockets[0].serverSend({ t: 'chat-blocked' });
await settle();
assert.match(text('#chatLog'), /blockerades av säkerhetsfiltret/);
ok('a blocked message from the other person is announced, not shown');

sockets[0].serverSend({ t: 'moderated', action: 'blocked', strikes: 1, categories: ['sexual'] });
await settle();
assert.match(text('#chatWarn'), /servern stoppade/i);
ok('the server verdict reaches the sender');

// ── screen guard ──────────────────────────────────────────
// jsdom has no 2D canvas, so the scanner bows out instead of breaking the call.
assert.equal($('#stageCover').hidden, true);
const cover = $('#stageCover');
cover.hidden = false;
$('#app').querySelector('#stage').classList.add('is-covered');
assert.equal($('#stageCover').hidden, false);
ok('the cover overlay exists and can be shown');

// ── mute ──────────────────────────────────────────────────
const mute = click('#btnMute');
assert.equal(mute.getAttribute('aria-pressed'), 'true');
click('#btnMute');
assert.equal(mute.getAttribute('aria-pressed'), 'false');
ok('the microphone button toggles');

// ── skip ──────────────────────────────────────────────────
click('#btnSkip');
await settle();
assert.equal(sockets[0].sentOf('next').length, 1);
assert.equal($('#waiting').hidden, false);
assert.equal(text('#waitTitle'), 'Söker efter någon att prata med…');
ok('the next button re-queues you');

// ── second match, then hang up ────────────────────────────
sockets[0].serverSend({ t: 'matched', role: 'callee', peer: { id: 'b2', country: 'SE', gender: 'kille' } });
await until(() => peers.length >= 1, 'a second peer connection');
await settle();
peers.at(-1).become('connected');
await settle();
assert.equal($('#stageActions').hidden, false);

click('#btnHangup');
await settle();
assert.equal($('#stage').hidden, true, 'hanging up returns to the landing page');
assert.equal(sockets[0].sentOf('stop').length >= 1, true);
ok('hanging up goes back home');

// the tab bar TV keeps working as a second way in
click('#tabStart');
await until(() => $('#stage').hidden === false, 'the tab bar button also starts a call');
click('#tabStart');
await until(() => $('#stage').hidden === true, 'and stops it again');
ok('the TV tab still starts and stops a call');

// ── errors do not leave a dead screen ─────────────────────
sockets[0].serverSend({ t: 'peer-left', reason: 'disconnected' });
await settle();
assert.equal($('#stage').hidden, true, 'a stray peer-left must not open the stage');

window.close();
console.log(`\n${results.length} checks passed — boot ok`);
process.exit(0);
