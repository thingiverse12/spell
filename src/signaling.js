// WebSocket client for the matchmaking + signalling server.
// Emits: open, close, welcome, online, searching, matched, peer-left,
//        signal, chat, idle, error, status

const defaultUrl = () => {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/ws`;
};

export class Signaling {
  constructor(url = defaultUrl(), { reconnect = true } = {}) {
    this.url = url;
    this.reconnect = reconnect;
    this.ws = null;
    this.queue = [];
    this.handlers = new Map();
    this.attempt = 0;
    this.manualClose = false;
    this.ready = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.handlers.get(type)?.delete(fn);
  }

  emit(type, payload) {
    for (const fn of this.handlers.get(type) || []) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`handler for "${type}" failed`, err);
      }
    }
  }

  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return Promise.resolve();
    }
    this.manualClose = false;

    return new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try {
        ws = new WebSocket(this.url);
      } catch (err) {
        return reject(err);
      }
      this.ws = ws;

      const openTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error('timeout'));
      }, 10_000);

      ws.addEventListener('open', () => {
        clearTimeout(openTimer);
        this.ready = true;
        this.attempt = 0;
        this.emit('open');
        for (const message of this.queue.splice(0)) this.rawSend(message);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!msg || typeof msg.t !== 'string') return;
        this.emit(msg.t, msg);
        this.emit('any', msg);
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(openTimer);
          reject(new Error('websocket error'));
        }
      });

      ws.addEventListener('close', () => {
        clearTimeout(openTimer);
        const wasReady = this.ready;
        this.ready = false;
        this.emit('close');
        if (!settled) {
          settled = true;
          reject(new Error('closed before open'));
          return;
        }
        if (wasReady && !this.manualClose && this.reconnect) this.scheduleReconnect();
      });
    });
  }

  scheduleReconnect() {
    this.attempt += 1;
    if (this.attempt > 8) {
      this.emit('status', { state: 'offline' });
      return;
    }
    const delay = Math.min(500 * 2 ** (this.attempt - 1), 8000);
    this.emit('status', { state: 'reconnecting', attempt: this.attempt, delay });
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.connect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  rawSend(message) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  send(message) {
    if (!this.rawSend(message)) {
      this.queue.push(message);
      if (this.queue.length > 20) this.queue.shift();
    }
  }

  close() {
    this.manualClose = true;
    clearTimeout(this.retryTimer);
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.ready = false;
  }
}
