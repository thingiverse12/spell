// The call state machine: idle → requesting → searching → connecting → connected.
// DOM-free on purpose, so it can be tested with fakes.

import { createPeer as defaultPeer } from './peer.js';

const findTimerDelay = 600;

export class Session {
  constructor({
    signal,
    media,
    getPrefs = () => ({}),
    createPeer = defaultPeer,
    delay = (fn, ms) => setTimeout(fn, ms),
  } = {}) {
    this.signal = signal;
    this.media = media;
    this.getPrefs = getPrefs;
    this.createPeer = createPeer;
    this.delay = delay;

    this.state = 'idle';
    this.rtc = null;
    this.peerInfo = null;
    this.handlers = new Map();
    this.pendingFind = null;
    this.pcState = 'new';
    this.ticket = 0;

    this.bindSignaling();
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
        console.error(`session handler "${type}" failed`, err);
      }
    }
  }

  setState(next) {
    if (this.state === next) return;
    const previous = this.state;
    this.state = next;
    this.emit('state', { state: next, previous });
  }

  bindSignaling() {
    this.signal.on('matched', (msg) => this.onMatched(msg));
    this.signal.on('signal', (msg) => this.onSignal(msg));
    this.signal.on('peer-left', () => this.onPeerLeft());
    this.signal.on('chat', (msg) => this.emit('chat', { text: msg.text, ts: msg.ts, mine: false }));
    // Moderation comes from the server, which is the one that decides.
    this.signal.on('chat-blocked', () => this.emit('chat-blocked'));
    this.signal.on('moderated', (msg) => this.emit('moderated', msg));
    this.signal.on('cooldown', (msg) => this.emit('cooldown', msg));
    this.signal.on('idle', () => {
      if (this.state !== 'idle') this.setState('idle');
    });
    this.signal.on('open', () => {
      // Reconnected while we were waiting: ask again.
      if (this.state === 'searching') this.find();
    });
    this.signal.on('status', (status) => this.emit('status', status));
  }

  prefs() {
    const prefs = this.getPrefs() || {};
    return {
      country: prefs.country || 'SE',
      gender: prefs.gender || 'alla',
      want: prefs.want || 'alla',
    };
  }

  async ensureMedia() {
    if (this.media.active) {
      this.emit('local', this.media.stream);
      return this.media.stream;
    }
    const stream = await this.media.open();
    this.emit('local', stream);
    return stream;
  }

  async start() {
    if (!['idle'].includes(this.state)) return;
    // Bumped by hangup so a slow camera prompt cannot resurrect a cancelled call.
    const ticket = ++this.ticket;
    this.setState('requesting');
    try {
      await this.ensureMedia();
    } catch (err) {
      if (ticket !== this.ticket) return;
      this.emit('error', err);
      this.setState('idle');
      return;
    }
    if (ticket !== this.ticket) return;
    try {
      await this.signal.connect();
    } catch {
      if (ticket !== this.ticket) return;
      this.emit('error', {
        title: 'Ingen kontakt med servern',
        message: 'Vi kunde inte nå matchningstjänsten. Kontrollera din anslutning och försök igen.',
        canTest: false,
      });
      this.setState('idle');
      return;
    }
    if (ticket !== this.ticket) return;
    this.setState('searching');
    this.find();
  }

  find() {
    this.signal.send({ t: 'find', ...this.prefs() });
  }

  async onMatched(msg) {
    this.disposePeer();
    this.peerInfo = msg.peer || null;
    this.pcState = 'new';
    this.emit('peer', this.peerInfo);
    this.setState('connecting');

    const rtc = this.createPeer({
      onIce: (candidate) => this.signal.send({ t: 'signal', data: { candidate } }),
      onTrack: (stream) => this.emit('remote', stream),
      onState: (state) => this.onPeerState(state),
    });
    this.rtc = rtc;
    rtc.addStream(this.media.stream);

    try {
      if (msg.role === 'caller') {
        const offer = await rtc.offer();
        this.signal.send({ t: 'signal', data: { sdp: offer } });
      }
    } catch (err) {
      console.error('could not create offer', err);
      this.emit('notice', 'Kunde inte starta samtalet. Söker igen.');
      this.next();
    }
  }

  async onSignal(msg) {
    const data = msg.data;
    if (!data || !this.rtc) return;
    try {
      if (data.sdp) {
        if (data.sdp.type === 'offer') {
          const answer = await this.rtc.acceptOffer(data.sdp);
          this.signal.send({ t: 'signal', data: { sdp: answer } });
        } else if (data.sdp.type === 'answer') {
          await this.rtc.acceptAnswer(data.sdp);
        }
      } else if (data.candidate) {
        await this.rtc.addIce(data.candidate);
      }
    } catch (err) {
      console.error('signalling failed', err);
    }
  }

  onPeerState(state) {
    this.pcState = state;
    this.emit('pcstate', state);
    if (state === 'connected' && this.state === 'connecting') {
      this.setState('connected');
      this.emit('started');
    } else if (state === 'failed') {
      this.emit('notice', 'Anslutningen misslyckades. Söker en ny person.');
      this.next();
    }
  }

  onPeerLeft() {
    this.disposePeer();
    this.peerInfo = null;
    this.emit('remote', null);
    this.emit('peer', null);
    if (this.state === 'idle') return;
    this.setState('searching');
    clearTimeout(this.pendingFind);
    this.pendingFind = this.delay(() => {
      if (this.state === 'searching') this.find();
    }, findTimerDelay);
  }

  /** Skip this person and look for the next one. */
  next() {
    if (this.state === 'idle') return;
    this.disposePeer();
    this.peerInfo = null;
    this.emit('remote', null);
    this.emit('peer', null);
    this.signal.send({ t: 'next' });
    this.setState('searching');
  }

  /** Leave the call, keep the camera warm for the preview. */
  hangup({ stopCamera = false } = {}) {
    this.ticket += 1;
    clearTimeout(this.pendingFind);
    this.disposePeer();
    this.peerInfo = null;
    this.emit('remote', null);
    this.emit('peer', null);
    this.signal.send({ t: 'stop' });
    this.setState('idle');
    if (stopCamera) {
      this.media.release();
      this.emit('local', null);
    }
  }

  cancelSearch() {
    this.hangup();
  }

  sendChat(text) {
    const clean = String(text || '').trim().slice(0, 300);
    if (!clean || this.state !== 'connected') return false;
    this.signal.send({ t: 'chat', text: clean });
    this.emit('chat', { text: clean, ts: Date.now(), mine: true });
    return true;
  }

  updatePrefs() {
    if (this.state === 'searching') this.find();
  }

  disposePeer() {
    this.rtc?.close();
    this.rtc = null;
    this.pcState = 'closed';
  }
}
