// A very small WebSocket (RFC 6455) server implementation.
// No dependencies: just the HTTP upgrade handshake and frame codec we need
// for short JSON control messages.

import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1 << 20; // 1 MiB is plenty for signalling + chat

const OP = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
};

export const acceptKey = (key) =>
  createHash('sha1').update(key + GUID).digest('base64');

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

/**
 * One live WebSocket connection.
 * Emits: 'message' (string), 'close' (), 'pong'
 */
export class Connection extends EventEmitter {
  constructor(socket, head) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.closed = false;
    this.lastSeen = Date.now();

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.feed(chunk));
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
    socket.on('end', () => this.finish());

    if (head && head.length) this.feed(head);
  }

  get open() {
    return !this.closed && !this.socket.destroyed;
  }

  feed(chunk) {
    if (!this.open) return;
    this.lastSeen = Date.now();
    this.buffer = this.buffer.length
      ? Buffer.concat([this.buffer, chunk])
      : Buffer.from(chunk);

    for (;;) {
      const buf = this.buffer;
      if (buf.length < 2) return;

      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) return this.fail(1009, 'frame too large');
        len = Number(big);
        offset = 10;
      }

      if (len > MAX_PAYLOAD) return this.fail(1009, 'frame too large');

      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;

      let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const out = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
        payload = out;
      } else {
        payload = Buffer.from(payload);
      }

      this.buffer = buf.subarray(offset + maskLen + len);
      this.handleFrame(fin, opcode, payload);
      if (!this.open) return;
    }
  }

  handleFrame(fin, opcode, payload) {
    if (opcode === OP.PING) {
      this.write(OP.PONG, payload);
      return;
    }
    if (opcode === OP.PONG) {
      this.emit('pong');
      return;
    }
    if (opcode === OP.CLOSE) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
      this.close(code === 1005 || code === 1006 ? 1000 : code);
      return;
    }
    if (opcode === OP.TEXT || opcode === OP.BINARY) {
      if (fin) {
        if (opcode === OP.TEXT) this.emit('message', payload.toString('utf8'));
        return;
      }
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      return;
    }
    if (opcode === OP.CONTINUATION) {
      this.fragments.push(payload);
      const total = this.fragments.reduce((n, b) => n + b.length, 0);
      if (total > MAX_PAYLOAD) return this.fail(1009, 'message too large');
      if (!fin) return;
      const full = Buffer.concat(this.fragments);
      this.fragments = [];
      if (this.fragmentOpcode === OP.TEXT) {
        this.emit('message', full.toString('utf8'));
      }
    }
  }

  write(opcode, payload) {
    if (!this.open) return;
    try {
      this.socket.write(encodeFrame(opcode, payload));
    } catch {
      this.finish();
    }
  }

  send(data) {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    this.write(OP.TEXT, Buffer.from(text, 'utf8'));
  }

  ping() {
    this.write(OP.PING, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    this.write(OP.CLOSE, payload);
    this.socket.end();
    this.finish();
  }

  fail(code, reason) {
    this.close(code, reason);
  }

  destroy() {
    this.socket.destroy();
    this.finish();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }
}

/**
 * Complete the opening handshake on an HTTP upgrade socket.
 * Returns a Connection, or null when the request is not a valid upgrade.
 */
export function handleUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();

  if (upgrade !== 'websocket' || !key) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }

  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    '',
    '',
  ].join('\r\n');

  socket.write(headers);
  return new Connection(socket, head);
}
