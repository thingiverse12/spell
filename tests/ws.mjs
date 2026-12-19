// End-to-end test: start the real server, connect two real WebSocket
// clients and walk through matchmaking, signalling, chat and hanging up.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

const kill = () => {
  if (!server.killed) server.kill('SIGTERM');
};
process.on('exit', kill);

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(50);
  }
  throw new Error(`server did not start\n${serverLog}`);
}

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const events = [];
  ws.addEventListener('message', (event) => {
    try {
      events.push(JSON.parse(event.data));
    } catch {
      /* ignore */
    }
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('websocket did not open')), 4000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('websocket error'));
    });
  });

  const take = (type) => {
    const i = events.findIndex((m) => m.t === type);
    return i === -1 ? null : events.splice(i, 1)[0];
  };

  return {
    ws,
    ready,
    events,
    take,
    send(message) {
      ws.send(JSON.stringify(message));
    },
    async waitFor(type, ms = 5000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const found = take(type);
        if (found) return found;
        if (Date.now() > deadline) {
          throw new Error(`timeout waiting for "${type}" (got ${JSON.stringify(events)})`);
        }
        await sleep(20);
      }
    },
    close() {
      ws.close();
    },
  };
}

const results = [];
const check = (name) => results.push(name);

await waitForServer();
console.log(`ok  server boots on ${PORT}`);

// static files
const index = await fetch(`${BASE}/`);
const html = await index.text();
assert.equal(index.status, 200);
assert.match(html, /NäraTV/);
assert.match(html, /src\/main\.js/);
check('index.html is served');

for (const path of ['/css/style.css', '/src/main.js', '/src/session.js', '/src/peer.js', '/src/moderation.js', '/src/visual-guard.js']) {
  const res = await fetch(`${BASE}${path}`);
  assert.equal(res.status, 200, `${path} should exist`);
  assert.ok(Number(res.headers.get('content-length')) > 0);
}
check('styles and modules are served');

let stats = await (await fetch(`${BASE}/api/stats`)).json();
assert.equal(stats.online, 0);
check('/api/stats reports an empty hall');

// two visitors
const alice = client();
const bob = client();
await Promise.all([alice.ready, bob.ready]);
const [welcomeA, welcomeB] = await Promise.all([alice.waitFor('welcome'), bob.waitFor('welcome')]);
assert.equal(welcomeA.online, 1);
assert.equal(welcomeB.online, 2);
assert.ok(welcomeA.id && welcomeB.id && welcomeA.id !== welcomeB.id);
check('two visitors connect and see each other');

// both get the live counter, and it never lags behind
await sleep(120);
const lastOnline = (c) => [...c.events].reverse().find((m) => m.t === 'online')?.count;
assert.equal(lastOnline(alice), 2);
assert.equal(lastOnline(bob), 2);
check('online count is broadcast to everyone');

await sleep(120);
stats = await (await fetch(`${BASE}/api/stats`)).json();
assert.equal(stats.online, 2);
assert.equal(await (await fetch(`${BASE}/healthz`)).json().then((d) => d.ok), true);
check('online counter is live');

alice.send({ t: 'find', country: 'SE', gender: 'kille', want: 'alla' });
const searching = await alice.waitFor('searching');
assert.equal(searching.waiting, 1);

bob.send({ t: 'find', country: 'SE', gender: 'tjej', want: 'alla' });
const [matchedA, matchedB] = await Promise.all([alice.waitFor('matched'), bob.waitFor('matched')]);
assert.equal(matchedA.role, 'caller');
assert.equal(matchedB.role, 'callee');
assert.equal(matchedA.peer.gender, 'tjej');
assert.equal(matchedB.peer.gender, 'kille');
check('two people are matched and get opposite roles');

alice.send({ t: 'signal', data: { sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n' } } });
const offer = await bob.waitFor('signal');
assert.equal(offer.data.sdp.type, 'offer');
assert.match(offer.data.sdp.sdp, /^v=0/);

bob.send({ t: 'signal', data: { candidate: { candidate: 'candidate:1 1 udp 1 10.0.0.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 } } });
const candidate = await alice.waitFor('signal');
assert.match(candidate.data.candidate.candidate, /^candidate:1/);
check('offer and ICE candidates are relayed between the pair');

alice.send({ t: 'chat', text: '  hej på dig  ' });
const chat = await bob.waitFor('chat');
assert.equal(chat.text, 'hej på dig');
check('chat messages reach the partner');

await sleep(50);
assert.equal(alice.events.filter((m) => m.t === 'chat').length, 0, 'chat must not echo back');

// The server, not the client, decides what is allowed in the chat.
alice.send({ t: 'chat', text: 'skicka nudes' });
const blocked = await bob.waitFor('chat-blocked');
const moderated = await alice.waitFor('moderated');
assert.equal(moderated.action, 'blocked');
assert.equal(moderated.strikes, 1);
assert.equal(bob.take('chat'), null, 'the dirty message is never relayed');
check('the server blocks sexual chat before it is relayed');

alice.send({ t: 'next' });
const left = await bob.waitFor('peer-left');
assert.equal(left.reason, 'skipped');
await alice.waitFor('searching');
check('skip tells the partner and re-queues the skipper');

bob.send({ t: 'find', country: 'SE', gender: 'tjej', want: 'alla' });
await sleep(250);
assert.equal(alice.take('matched'), null, 'the same pair should not instantly re-match');
check('the same two people are not paired twice in a row');

bob.close();
const dropDeadline = Date.now() + 3000;
for (;;) {
  stats = await (await fetch(`${BASE}/api/stats`)).json();
  if (stats.online === 1) break;
  if (Date.now() > dropDeadline) throw new Error(`online should drop to 1, got ${stats.online}`);
  await sleep(40);
}
check('closing the tab updates the online counter');

// a new stranger arrives and gets connected to the waiting alice
const cara = client();
await cara.ready;
await cara.waitFor('welcome');
alice.send({ t: 'find', country: 'SE', gender: 'kille', want: 'alla' });
cara.send({ t: 'find', country: 'SE', gender: 'tjej', want: 'alla' });
const [reA, reB] = await Promise.all([alice.waitFor('matched'), cara.waitFor('matched')]);
assert.equal(reA.role, 'caller');
assert.ok(reA.peer.id && reB.peer.id);

cara.close();
const gone = await alice.waitFor('peer-left');
assert.equal(gone.reason, 'disconnected');
check('closing the tab reports the partner as gone');

alice.send({ t: 'stop' });
await alice.waitFor('idle');
alice.close();
check('hang up returns the client to idle');

await sleep(150);

// the upgrade route only answers on /ws
const wrongRoute = await new Promise((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/nope`);
  ws.addEventListener('error', () => resolve('rejected'));
  ws.addEventListener('open', () => resolve('opened'));
  setTimeout(() => resolve('timeout'), 1500);
});
assert.equal(wrongRoute, 'rejected');
check('websocket upgrade is only accepted on /ws');

kill();
console.log(`\n${results.length} checks passed — ws ok`);
process.exit(0);
