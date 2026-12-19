// Matchmaking unit tests — no sockets, just a fake clock and fake clients.

import assert from 'node:assert/strict';
import { Hall } from '../server/hall.mjs';

let clock = 1_000;
const now = () => clock;
let onlineChanges = [];
let hall = new Hall({ now, onOnline: (count) => onlineChanges.push(count) });

function person(id) {
  return {
    id,
    inbox: [],
    send(message) {
      this.inbox.push(message);
    },
    last() {
      return this.inbox[this.inbox.length - 1];
    },
    types() {
      return this.inbox.map((m) => m.t);
    },
  };
}

const test = (name, fn) => {
  try {
    fn();
    console.log(`ok  ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
};

test('two people looking for each other get paired', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  hall.add(a);
  hall.add(b);

  hall.find(a, { country: 'SE', gender: 'kille', want: 'alla' });
  assert.equal(a.last().t, 'searching');

  hall.find(b, { country: 'SE', gender: 'tjej', want: 'alla' });
  assert.equal(a.last().t, 'matched');
  assert.equal(b.last().t, 'matched');
  assert.equal(a.last().role, 'caller');
  assert.equal(b.last().role, 'callee');
  assert.equal(a.last().peer.country, 'SE');
  assert.equal(hall.waiting, 0);
});

test('different countries wait, then widen to the whole world', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  hall.add(a).add(b);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'DE' });
  assert.equal(a.last().t, 'searching');
  assert.ok(!a.types().includes('matched'));

  clock += 4_200;
  hall.tick();
  assert.equal(a.last().t, 'matched');
  assert.equal(b.last().t, 'matched');
});

test('gender preference is respected both ways', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const wrong = person('wrong');
  const right = person('right');
  hall.add(a).add(wrong).add(right);

  hall.find(a, { country: 'SE', gender: 'kille', want: 'tjej' });
  hall.find(wrong, { country: 'SE', gender: 'kille', want: 'tjej' });
  assert.ok(!a.types().includes('matched'), 'two men should not match a man looking for a woman');

  hall.find(right, { country: 'SE', gender: 'tjej', want: 'alla' });
  assert.equal(a.last().t, 'matched');
  assert.equal(a.last().peer.gender, 'tjej');
});

test('skip notifies the partner and does not instantly re-pair', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  hall.add(a).add(b);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'SE' });

  hall.next(a);
  assert.equal(b.last().t, 'peer-left');
  assert.equal(a.last().t, 'searching');

  b.inbox.length = 0;
  hall.find(b, { country: 'SE' });
  assert.ok(!b.types().includes('matched'), 'same pair should be avoided for a while');

  clock += 8_200;
  hall.tick();
  assert.equal(b.last().t, 'matched');
  assert.equal(a.last().t, 'matched');
  assert.notEqual(a.last().peer.id, undefined);
});

test('signalling and chat only travel to the partner', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  const outsider = person('c');
  hall.add(a).add(b).add(outsider);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'SE' });

  a.inbox.length = 0;
  b.inbox.length = 0;
  hall.relay(a, { sdp: { type: 'offer', sdp: 'v=0' } });
  assert.deepEqual(b.last(), { t: 'signal', data: { sdp: { type: 'offer', sdp: 'v=0' } } });

  hall.relay(b, { candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } });
  assert.equal(a.last().t, 'signal');
  assert.equal(a.last().data.candidate.candidate, 'candidate:1');

  assert.equal(hall.relay(outsider, { sdp: { type: 'offer', sdp: '' } }), false);
  assert.equal(hall.chat(a, '  hej  '), true);
  assert.equal(b.last().t, 'chat');
  assert.equal(b.last().text, 'hej');
  assert.equal(hall.chat(outsider, 'hej'), false);
});

test('chat is rate limited and cleaned', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  hall.add(a).add(b);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'SE' });

  for (let i = 0; i < 6; i++) assert.equal(hall.chat(a, `m${i}`), true);
  assert.equal(hall.chat(a, 'för många'), false, 'seventh message inside 5s is dropped');

  clock += 5_100;
  assert.equal(hall.chat(a, 'igen'), true);
  assert.equal(hall.chat(a, '\u0000noll\u0007kontroll'), true);
  assert.ok(!/[\u0000-\u001f]/.test(b.last().text));
});

test('leaving tells the partner and keeps the online counter honest', () => {
  hall = new Hall({ now, onOnline: (n) => onlineChanges.push(n) });
  onlineChanges = [];
  const a = person('a');
  const b = person('b');
  hall.add(a).add(b);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'SE' });
  assert.equal(hall.online, 2);

  a.inbox.length = 0;
  hall.remove(b);
  assert.equal(a.last().t, 'peer-left');
  assert.equal(a.last().reason, 'disconnected');
  assert.equal(hall.online, 1);
  assert.equal(hall.waiting, 0);
  assert.ok(onlineChanges.includes(1));
});

test('stop clears the queue', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  hall.add(a);
  hall.find(a, { country: 'SE' });
  assert.equal(hall.waiting, 1);
  hall.stop(a);
  assert.equal(hall.waiting, 0);
  assert.equal(a.last().t, 'idle');
});

test('sexual or hateful chat never reaches the other person', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  hall.add(a).add(b);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'SE' });
  a.inbox.length = 0;
  b.inbox.length = 0;

  assert.equal(hall.chat(a, 'hej! hur mår du?'), true);
  assert.equal(b.last().t, 'chat');

  b.inbox.length = 0;
  assert.equal(hall.chat(a, 'skicka nudes'), false, 'blocked, not relayed');
  assert.equal(b.types().includes('chat'), false, 'the partner never sees it');
  assert.equal(b.last().t, 'chat-blocked');
  assert.equal(a.last().t, 'moderated');
  assert.equal(a.last().action, 'blocked');
  assert.equal(a.last().strikes, 1);
});

test('obfuscated sexual text is blocked as well', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  hall.add(a).add(b);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'SE' });
  b.inbox.length = 0;
  assert.equal(hall.chat(a, 'f!tt@n'), false);
  assert.equal(b.types().includes('chat'), false);
});

test('three strikes pause the person and take them out of the call', () => {
  hall = new Hall({ now, onOnline() {} });
  const a = person('a');
  const b = person('b');
  hall.add(a).add(b);
  hall.find(a, { country: 'SE' });
  hall.find(b, { country: 'SE' });

  hall.chat(a, 'hora');
  hall.chat(a, 'jag ska döda dig');
  clock += 5_100;
  hall.chat(a, 'kuk');
  assert.equal(a.last().t, 'idle');
  assert.ok(a.types().includes('cooldown'));
  assert.equal(b.last().t, 'peer-left');
  assert.equal(b.last().reason, 'moderated');
  assert.equal(hall.waiting, 0);

  // Matching again is refused while the pause lasts.
  a.inbox.length = 0;
  assert.equal(hall.find(a, { country: 'SE' }), false);
  assert.equal(a.last().t, 'cooldown');
  assert.ok(a.last().seconds > 0);

  clock += 61_000;
  assert.equal(hall.find(a, { country: 'SE' }), true, 'back after the pause');
});

console.log('\nhall ok');
