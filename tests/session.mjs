// Call state machine tests with a fake socket, fake camera and fake WebRTC.

import assert from 'node:assert/strict';
import { Session } from '../src/session.js';

function fakeSignal() {
  const handlers = new Map();
  return {
    connected: 0,
    sent: [],
    on(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
      return () => handlers.get(type).delete(fn);
    },
    emit(type, payload) {
      for (const fn of handlers.get(type) || []) fn(payload);
    },
    async connect() {
      this.connected += 1;
    },
    send(message) {
      this.sent.push(message);
    },
    last() {
      return this.sent[this.sent.length - 1];
    },
    of(type) {
      return this.sent.filter((m) => m.t === type);
    },
  };
}

const fakeStream = { kind: 'local-stream', getTracks: () => [] };

function fakeMedia() {
  return {
    active: false,
    stream: fakeStream,
    open() {
      this.active = true;
      return Promise.resolve(this.stream);
    },
    release() {
      this.active = false;
    },
  };
}

function fakePeers() {
  const made = [];
  const factory = (options) => {
    const peer = {
      options,
      closed: false,
      addStream(stream) {
        this.stream = stream;
      },
      async offer() {
        return { type: 'offer', sdp: 'offer-sdp' };
      },
      async acceptOffer(description) {
        this.acceptedOffer = description;
        return { type: 'answer', sdp: 'answer-sdp' };
      },
      async acceptAnswer(description) {
        this.acceptedAnswer = description;
      },
      async addIce(candidate) {
        this.ice = candidate;
      },
      close() {
        this.closed = true;
      },
    };
    made.push(peer);
    return peer;
  };
  return { factory, made };
}

function build(overrides = {}) {
  const signal = fakeSignal();
  const media = fakeMedia();
  const { factory, made } = fakePeers();
  const session = new Session({
    signal,
    media,
    createPeer: factory,
    delay: (fn) => fn(),
    getPrefs: () => ({ country: 'SE', gender: 'kille', want: 'tjej' }),
    ...overrides,
  });
  const events = [];
  for (const type of ['state', 'local', 'remote', 'peer', 'chat', 'error', 'notice', 'pcstate', 'moderated', 'chat-blocked', 'cooldown']) {
    session.on(type, (payload) => events.push({ type, payload }));
  }
  return { session, signal, media, peers: made, events };
}

const test = async (name, fn) => {
  await fn();
  console.log(`ok  ${name}`);
};

await test('start opens the camera, connects and looks for someone', async () => {
  const { session, signal, media } = build();
  await session.start();
  assert.equal(media.active, true);
  assert.equal(signal.connected, 1);
  assert.equal(session.state, 'searching');
  assert.deepEqual(signal.last(), { t: 'find', country: 'SE', gender: 'kille', want: 'tjej' });
});

await test('the caller creates the offer and sends it', async () => {
  const { session, signal, peers } = build();
  await session.start();
  signal.emit('matched', { role: 'caller', peer: { country: 'NO', gender: 'tjej' } });
  await Promise.resolve();
  assert.equal(peers.length, 1);
  assert.equal(peers[0].stream, fakeStream);
  assert.equal(session.state, 'connecting');
  const offer = signal.of('signal').at(-1);
  assert.deepEqual(offer, { t: 'signal', data: { sdp: { type: 'offer', sdp: 'offer-sdp' } } });
});

await test('the callee answers an offer and applies ICE candidates', async () => {
  const { session, signal, peers } = build();
  await session.start();
  signal.emit('matched', { role: 'callee', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();
  assert.equal(signal.of('signal').length, 0, 'callee waits for the offer');

  signal.emit('signal', { data: { sdp: { type: 'offer', sdp: 'far-side' } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(peers[0].acceptedOffer, { type: 'offer', sdp: 'far-side' });
  assert.deepEqual(signal.of('signal').at(-1), {
    t: 'signal',
    data: { sdp: { type: 'answer', sdp: 'answer-sdp' } },
  });

  signal.emit('signal', { data: { candidate: { candidate: 'candidate:9' } } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(peers[0].ice, { candidate: 'candidate:9' });
});

await test('connected when the peer connection reports it', async () => {
  const { session, signal, peers, events } = build();
  await session.start();
  signal.emit('matched', { role: 'caller', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();
  peers[0].options.onState('connected');
  assert.equal(session.state, 'connected');
  assert.ok(events.some((e) => e.type === 'state' && e.payload.state === 'connected'));
});

await test('next hangs up the peer and searches again', async () => {
  const { session, signal, peers } = build();
  await session.start();
  signal.emit('matched', { role: 'caller', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();
  session.next();
  assert.equal(peers[0].closed, true);
  assert.deepEqual(signal.last(), { t: 'next' });
  assert.equal(session.state, 'searching');
});

await test('a partner leaving puts us back in the queue', async () => {
  const { session, signal } = build();
  await session.start();
  signal.emit('matched', { role: 'caller', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();
  signal.sent.length = 0;
  signal.emit('peer-left', { reason: 'skipped' });
  assert.equal(session.state, 'searching');
  assert.ok(signal.of('find').length >= 1, 'should look for the next person');
});

await test('chat only works inside a call and is echoed to the UI', async () => {
  const { session, signal, events } = build();
  await session.start();
  assert.equal(session.sendChat('hej'), false);

  signal.emit('matched', { role: 'caller', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();
  session.state = 'connected';
  assert.equal(session.sendChat('  hej  '), true);
  assert.deepEqual(signal.last(), { t: 'chat', text: 'hej' });
  assert.ok(events.some((e) => e.type === 'chat' && e.payload.mine === true));

  signal.emit('chat', { text: 'tja', ts: 1 });
  assert.ok(events.some((e) => e.type === 'chat' && e.payload.text === 'tja' && e.payload.mine === false));
});

await test('hang up stops everything and returns to idle', async () => {
  const { session, signal, media } = build();
  await session.start();
  signal.emit('matched', { role: 'caller', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();
  session.hangup();
  assert.equal(session.state, 'idle');
  assert.deepEqual(signal.last(), { t: 'stop' });
  assert.equal(media.active, true, 'camera stays warm for the preview');

  session.hangup({ stopCamera: true });
  assert.equal(media.active, false);
});

await test('cancelling while the camera prompt is open never starts a call', async () => {
  let finishOpen;
  const media = {
    active: false,
    open() {
      return new Promise((resolve) => {
        finishOpen = () => {
          media.active = true;
          resolve(fakeStream);
        };
      });
    },
  };
  const { session, signal } = build({ media });
  const starting = session.start();
  assert.equal(session.state, 'requesting');
  session.hangup();
  finishOpen();
  await starting;
  assert.equal(session.state, 'idle');
  assert.equal(signal.connected, 0, 'a cancelled call must not connect or search');
  assert.equal(signal.sent.filter((m) => m.t === 'find').length, 0);
});

await test('a blocked camera surfaces an error and never pretends to search', async () => {
  const media = {
    active: false,
    async open() {
      throw { title: 'Kameran är blockerad', message: 'Tillåt kamera', canTest: true };
    },
  };
  const { session, signal, events } = build({ media });
  await session.start();
  assert.equal(session.state, 'idle');
  assert.equal(signal.connected, 0);
  assert.equal(events.find((e) => e.type === 'error').payload.title, 'Kameran är blockerad');
});

await test('test mode works without a camera', async () => {
  const media = {
    active: true,
    stream: { synthetic: true },
    async open() {
      return this.stream;
    },
  };
  const signal = fakeSignal();
  const { factory } = fakePeers();
  const session = new Session({ signal, media, createPeer: factory, delay: (fn) => fn() });
  const locals = [];
  session.on('local', (s) => locals.push(s));
  await session.start();
  assert.equal(session.state, 'searching');
  assert.deepEqual(locals[0], { synthetic: true });
});

await test('a failed connection reports and skips', async () => {
  const { session, signal, peers, events } = build();
  await session.start();
  signal.emit('matched', { role: 'caller', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();
  peers[0].options.onState('failed');
  assert.ok(events.some((e) => e.type === 'notice'));
  assert.equal(signal.last().t, 'next');
  assert.equal(session.state, 'searching');
});

await test('moderation messages are passed on to the UI', async () => {
  const { session, signal, events } = build();
  await session.start();
  signal.emit('matched', { role: 'caller', peer: { country: 'SE', gender: 'tjej' } });
  await Promise.resolve();

  signal.emit('chat-blocked');
  signal.emit('moderated', { action: 'blocked', strikes: 1, categories: ['sexual'] });
  signal.emit('cooldown', { seconds: 60 });

  const types = events.map((e) => e.type);
  assert.ok(types.includes('chat-blocked'));
  assert.equal(events.find((e) => e.type === 'moderated').payload.action, 'blocked');
  assert.equal(events.find((e) => e.type === 'cooldown').payload.seconds, 60);
});

console.log('\nsession ok');
