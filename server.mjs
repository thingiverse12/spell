// NäraTV — lokal server.
//
//   * serverar den statiska appen (inget byggsteg)
//   * kör WebSocket på /ws för matchning, WebRTC-signalering och chatt
//
// Kör med: npm start

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createGateway } from './server/gateway.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '0.0.0.0';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const gateway = createGateway();

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return send(res, 400, 'text/plain; charset=utf-8', 'Bad request');
  }

  if (pathname === '/healthz') {
    return send(res, 200, TYPES['.json'], JSON.stringify({ ok: true, online: gateway.hall.online }));
  }

  if (pathname === '/api/stats') {
    res.writeHead(200, {
      'content-type': TYPES['.json'],
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    });
    return res.end(JSON.stringify({
      online: gateway.hall.online,
      waiting: gateway.hall.waiting,
      matches: gateway.hall.matches,
    }));
  }

  if (pathname.endsWith('/')) pathname += 'index.html';

  const relative = normalize(pathname).replace(/^([/\\])+/, '');
  const file = resolve(join(ROOT, relative));
  if (file !== ROOT && !file.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep)) {
    return send(res, 403, TYPES['.txt'], 'Forbidden');
  }

  let body;
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    body = await readFile(file);
  } catch {
    // Single page app: unknown paths without an extension fall back to the shell.
    if (!extname(relative)) {
      try {
        body = await readFile(join(ROOT, 'index.html'));
        return send(res, 200, TYPES['.html'], body, 'no-cache');
      } catch {
        /* fall through */
      }
    }
    return send(res, 404, TYPES['.txt'], 'Hittades inte');
  }

  const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
  const cache = /\.(png|jpg|webp|ico|woff2)$/i.test(file) ? 'public, max-age=3600' : 'no-cache';
  return send(res, 200, type, body, cache);
}

function send(res, status, type, body, cache = 'no-store') {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, TYPES['.txt'], 'Method not allowed');
  }
  serveStatic(req, res).catch((err) => {
    console.error('request failed', err);
    if (!res.headersSent) send(res, 500, TYPES['.txt'], 'Serverfel');
  });
});

gateway.attach(server);

server.listen(PORT, HOST, () => {
  console.log(`NäraTV running at http://${HOST}:${PORT}`);
});

function shutdown() {
  for (const client of gateway.clients.values()) client.conn.close(1001, 'server shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export { server, gateway };
