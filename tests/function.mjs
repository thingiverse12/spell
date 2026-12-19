// The Vercel Function (api/ws.js) must be an http.Server that speaks
// WebSocket on both /ws and /api/ws. This runs it the same way Vercel does:
// import the default export and let it accept upgrades, without listening
// inside the module.

import assert from 'node:assert/strict';

import server from '../api/ws.js';

assert.ok(server && typeof server.listen === 'function', 'api/ws.js must export an http.Server');

const port = 4900 + Math.floor(Math.random() * 90);
await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(path) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  const messages = [];
  ws.addEventListener('message', (event) => {
    try {
      messages.push(JSON.parse(event.data));
    } catch {
      /* ignore */
    }
  });
  const opened = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 3000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(true);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  return {
    ws,
    messages,
    opened,
    take(type) {
      const i = messages.findIndex((m) => m.t === type);
      return i === -1 ? null : messages.splice(i, 1)[0];
    },
    async waitFor(type, ms = 3000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const found = this.take(type);
        if (found) return found;
        if (Date.now() > deadline) throw new Error(`timeout waiting for ${type}`);
        await sleep(20);
      }
    },
  };
}

const viaFunctionRoute = await connect('/api/ws');
assert.equal(viaFunctionRoute.opened, true, '/api/ws should accept the upgrade');
const welcome = await viaFunctionRoute.waitFor('welcome');
assert.ok(welcome.id);
console.log('ok  api/ws.js accepts websocket upgrades on /api/ws');

const viaRewrite = await connect('/ws');
assert.equal(viaRewrite.opened, true, '/ws should be accepted by the same function');
await viaRewrite.waitFor('welcome');
console.log('ok  the same function also answers on /ws');

viaFunctionRoute.ws.send(JSON.stringify({ t: 'find', country: 'SE', gender: 'kille', want: 'alla' }));
await viaFunctionRoute.waitFor('searching');
viaRewrite.ws.send(JSON.stringify({ t: 'find', country: 'SE', gender: 'tjej', want: 'alla' }));
const [a, b] = await Promise.all([
  viaFunctionRoute.waitFor('matched'),
  viaRewrite.waitFor('matched'),
]);
assert.equal(a.role, 'caller');
assert.equal(b.role, 'callee');
console.log('ok  two visitors are matched through the function');

viaFunctionRoute.ws.send(JSON.stringify({ t: 'chat', text: 'hej' }));
const chat = await viaRewrite.waitFor('chat');
assert.equal(chat.text, 'hej');
console.log('ok  chat is relayed through the function');

viaFunctionRoute.ws.close();
viaRewrite.ws.close();
await sleep(100);

await new Promise((resolve) => server.close(resolve));
console.log('\nfunction ok');
process.exit(0);
