// Vercel Function that serves the WebSocket endpoint (/ws via a rewrite).
//
// Vercel accepts WebSocket upgrades on Node Functions that export an
// http.Server; the upgrade request is emitted on the server just like with
// Express + ws. Our hand-written gateway listens for that event.

import { createServer } from 'node:http';

import { createGateway } from '../server/gateway.mjs';

const gateway = createGateway();

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end('NäraTV websocket endpoint. Anslut med WebSocket till /ws.\n');
});

gateway.attach(server);

export default server;
