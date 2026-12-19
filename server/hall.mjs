// Matchmaking for the video chat.
//
// Pure logic: it never touches sockets directly, it only calls client.send().
// That keeps it easy to unit test with fake clients.

import { scanText } from '../src/moderation.js';

const WIDEN_AFTER = 4000; // look outside your country after this long
const AVOID_REPEAT = 8000; // don't pair the same two people straight again
const MAX_CHAT = 300;
const STRIKES_BEFORE_COOLDOWN = 3;
const COOLDOWN_MS = 60_000;

export const GENDERS = ['kille', 'tjej', 'annat'];
export const WANTS = ['alla', 'kille', 'tjej'];

function cleanText(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, MAX_CHAT);
}

export class Hall {
  constructor({
    now = () => Date.now(),
    onOnline = () => {},
    widenAfter = WIDEN_AFTER,
    avoidRepeat = AVOID_REPEAT,
  } = {}) {
    this.now = now;
    this.onOnline = onOnline;
    this.widenAfter = widenAfter;
    this.avoidRepeat = avoidRepeat;
    this.clients = new Set();
    this.queue = [];
    this.pairs = new Map();
    this.matches = 0;
  }

  get online() {
    return this.clients.size;
  }

  get waiting() {
    return this.queue.length;
  }

  info(client) {
    return {
      id: client.id,
      country: client.country,
      gender: client.gender,
    };
  }

  add(client) {
    client.country = client.country || 'SE';
    client.gender = client.gender || 'alla';
    client.want = client.want || 'alla';
    client.findingSince = null;
    client.lastPeer = null;
    client.lastPeerAt = 0;
    client.chatTimes = [];
    client.strikes = 0;
    client.cooldownUntil = 0;
    this.clients.add(client);
    this.onOnline(this.online);
    return this;
  }

  remove(client) {
    const peer = this.pairs.get(client);
    if (peer) {
      this.pairs.delete(client);
      this.pairs.delete(peer);
      peer.send({ t: 'peer-left', reason: 'disconnected' });
    }
    this.clients.delete(client);
    this.dropFromQueue(client);
    this.onOnline(this.online);
  }

  dropFromQueue(client) {
    const i = this.queue.indexOf(client);
    if (i !== -1) this.queue.splice(i, 1);
  }

  setPrefs(client, prefs = {}) {
    // Country codes are open ended, so only validate the shape.
    if (typeof prefs.country === 'string' && /^[A-Za-z]{2,6}$/.test(prefs.country)) {
      client.country = prefs.country.toUpperCase();
    }
    if (GENDERS.includes(prefs.gender)) client.gender = prefs.gender;
    if (WANTS.includes(prefs.want)) client.want = prefs.want;
  }

  find(client, prefs = {}) {
    const until = client.cooldownUntil || 0;
    if (until > this.now()) {
      client.send({ t: 'cooldown', seconds: Math.ceil((until - this.now()) / 1000) });
      return false;
    }
    this.setPrefs(client, prefs);
    if (this.pairs.has(client)) this.unpair(client, 'left');
    if (!this.queue.includes(client)) {
      client.findingSince = this.now();
      this.queue.push(client);
    }
    this.match();
    if (this.queue.includes(client)) {
      client.send({ t: 'searching', waiting: this.queue.length, online: this.online });
    }
    return this.queue.includes(client);
  }

  /** Skip the current partner and immediately look for a new one. */
  next(client) {
    this.unpair(client, 'skipped');
    this.dropFromQueue(client);
    client.findingSince = this.now();
    this.queue.push(client);
    client.send({ t: 'searching', waiting: this.queue.length, online: this.online });
    this.match();
  }

  /** Stop searching or hang up. */
  stop(client) {
    this.unpair(client, 'left');
    this.dropFromQueue(client);
    client.findingSince = null;
    client.send({ t: 'idle' });
  }

  unpair(client, reason) {
    const peer = this.pairs.get(client);
    if (!peer) return null;
    this.pairs.delete(client);
    this.pairs.delete(peer);
    const at = this.now();
    client.lastPeer = peer.id;
    client.lastPeerAt = at;
    peer.lastPeer = client.id;
    peer.lastPeerAt = at;
    peer.send({ t: 'peer-left', reason });
    return peer;
  }

  relay(client, data) {
    const peer = this.pairs.get(client);
    if (!peer || !data || typeof data !== 'object') return false;
    // Only forward the two shapes a WebRTC handshake needs.
    const payload = {};
    if (data.sdp && typeof data.sdp === 'object') {
      payload.sdp = { type: String(data.sdp.type), sdp: String(data.sdp.sdp) };
    } else if (data.candidate && typeof data.candidate === 'object') {
      payload.candidate = {
        candidate: String(data.candidate.candidate ?? ''),
        sdpMid: data.candidate.sdpMid ?? null,
        sdpMLineIndex: data.candidate.sdpMLineIndex ?? null,
        usernameFragment: data.candidate.usernameFragment ?? null,
      };
    } else {
      return false;
    }
    peer.send({ t: 'signal', data: payload });
    return true;
  }

  chat(client, raw) {
    const peer = this.pairs.get(client);
    const text = cleanText(raw);
    if (!peer || !text) return false;

    // The server is the one that decides: nothing that breaks the rules is
    // ever relayed, even if a client skips its own check.
    const verdict = scanText(text);
    if (verdict.flagged) {
      client.strikes = (client.strikes || 0) + 1;
      const kicked = client.strikes >= STRIKES_BEFORE_COOLDOWN;
      peer.send({ t: 'chat-blocked' });
      client.send({
        t: 'moderated',
        action: kicked ? 'cooldown' : 'blocked',
        strikes: client.strikes,
        categories: verdict.categories,
      });
      if (kicked) {
        client.cooldownUntil = this.now() + COOLDOWN_MS;
        this.unpair(client, 'moderated');
        this.dropFromQueue(client);
        client.send({ t: 'cooldown', seconds: Math.round(COOLDOWN_MS / 1000) });
        client.send({ t: 'idle' });
      }
      return false;
    }

    const at = this.now();
    client.chatTimes = client.chatTimes.filter((t) => at - t < 5000);
    if (client.chatTimes.length >= 6) return false;
    client.chatTimes.push(at);

    peer.send({ t: 'chat', text, ts: at });
    return true;
  }

  tick() {
    this.match();
  }

  compatible(a, b) {
    if (a === b) return false;
    const at = this.now();
    if (a.lastPeer === b.id && at - a.lastPeerAt < this.avoidRepeat) return false;
    if (b.lastPeer === a.id && at - b.lastPeerAt < this.avoidRepeat) return false;
    if (a.want !== 'alla' && a.want !== b.gender) return false;
    if (b.want !== 'alla' && b.want !== a.gender) return false;

    const sameCountry = a.country === b.country;
    const worldwide = a.country === 'ALLA' || b.country === 'ALLA';
    if (sameCountry || worldwide) return true;

    const waited = Math.min(at - a.findingSince, at - b.findingSince);
    return waited >= this.widenAfter;
  }

  match() {
    const candidates = [...this.queue].sort((a, b) => a.findingSince - b.findingSince);
    for (const a of candidates) {
      if (!this.queue.includes(a) || this.pairs.has(a)) continue;
      const b = this.queue.find((other) => other !== a && this.compatible(a, other));
      if (b) this.pair(a, b);
    }
  }

  pair(a, b) {
    this.dropFromQueue(a);
    this.dropFromQueue(b);
    this.pairs.set(a, b);
    this.pairs.set(b, a);
    a.findingSince = null;
    b.findingSince = null;
    this.matches += 1;
    a.send({ t: 'matched', role: 'caller', peer: this.info(b), match: this.matches });
    b.send({ t: 'matched', role: 'callee', peer: this.info(a), match: this.matches });
  }
}
