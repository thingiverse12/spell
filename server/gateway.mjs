// Shared socket gateway: takes an http.Server, answers WebSocket upgrades on
// /ws and wires them to the matchmaking hall.
//
// Used both by the standalone server (server.mjs) and by the Vercel Function
// (api/ws.js), so the deployed version behaves exactly like the local one.

import { randomUUID } from 'node:crypto';

import { Hall } from './hall.mjs';
import { handleUpgrade } from './ws.mjs';

const PING_AFTER = 25_000;
const DROP_AFTER = 70_000;

export function createGateway({ path = '/ws' } = {}) {
  const clients = new Map();
  const hall = new Hall({
    onOnline(count) {
      broadcast({ t: 'online', count });
    },
  });

  function broadcast(message) {
    for (const client of clients.values()) client.send(message);
  }

  function attach(server) {
    server.on('upgrade', (req, socket, head) => {
      let pathname;
      try {
        pathname = new URL(req.url, 'http://localhost').pathname;
      } catch {
        pathname = req.url;
      }
      // Accept the canonical route plus the Vercel function route.
      if (pathname !== path && pathname !== '/api/ws') {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
      }

      const conn = handleUpgrade(req, socket, head);
      if (!conn) return;

      const client = {
        id: randomUUID().slice(0, 8),
        conn,
        send(message) {
          if (conn.open) conn.send(message);
        },
      };

      clients.set(client.id, client);
      hall.add(client);
      client.send({ t: 'welcome', id: client.id, online: hall.online });

      conn.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return client.send({ t: 'error', code: 'bad-json' });
        }
        if (!msg || typeof msg !== 'object') return;

        switch (msg.t) {
          case 'find':
            hall.find(client, msg);
            break;
          case 'next':
            hall.next(client);
            break;
          case 'stop':
            hall.stop(client);
            break;
          case 'signal':
            hall.relay(client, msg.data);
            break;
          case 'chat':
            hall.chat(client, msg.text);
            break;
          case 'ping':
            client.send({ t: 'pong', ts: Date.now() });
            break;
          default:
            break;
        }
      });

      conn.on('close', () => {
        clients.delete(client.id);
        hall.remove(client);
      });
    });

    const tick = setInterval(() => {
      hall.tick();
      const now = Date.now();
      for (const client of clients.values()) {
        const idle = now - client.conn.lastSeen;
        if (idle > DROP_AFTER) client.conn.destroy();
        else if (idle > PING_AFTER) client.conn.ping();
      }
    }, 1000);
    tick.unref?.();

    server.on('close', () => clearInterval(tick));
    return server;
  }

  return { hall, clients, attach, broadcast };
}
