// Thin wrapper around RTCPeerConnection. Keeps the boring parts
// (ICE buffering, description state) away from the UI.

export const DEFAULT_ICE = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export function createPeer({
  onIce = () => {},
  onTrack = () => {},
  onState = () => {},
  iceServers = DEFAULT_ICE,
} = {}) {
  const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
  const pending = [];
  let remoteReady = false;

  pc.addEventListener('icecandidate', (event) => {
    if (event.candidate) onIce(event.candidate.toJSON ? event.candidate.toJSON() : event.candidate);
  });

  pc.addEventListener('track', (event) => {
    const [stream] = event.streams;
    if (stream) onTrack(stream);
  });

  pc.addEventListener('connectionstatechange', () => {
    onState(pc.connectionState);
  });

  const flush = async () => {
    while (pending.length) {
      const candidate = pending.shift();
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        /* a late or duplicate candidate is not fatal */
      }
    }
  };

  return {
    pc,

    addStream(stream) {
      for (const track of stream?.getTracks() || []) pc.addTrack(track, stream);
    },

    async offer() {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      return pc.localDescription;
    },

    async acceptOffer(description) {
      await pc.setRemoteDescription(description);
      remoteReady = true;
      await flush();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      return pc.localDescription;
    },

    async acceptAnswer(description) {
      if (pc.signalingState !== 'have-local-offer') return;
      await pc.setRemoteDescription(description);
      remoteReady = true;
      await flush();
    },

    async replaceTracks(stream) {
      const tracks = stream?.getTracks?.() || [];
      for (const sender of pc.getSenders?.() || []) {
        const kind = sender.track?.kind;
        const next = tracks.find((track) => track.kind === kind);
        if (!next || !sender.replaceTrack) continue;
        try {
          await sender.replaceTrack(next);
        } catch {
          /* the call keeps running with the old track */
        }
      }
    },

    async addIce(candidate) {
      if (!remoteReady) {
        if (pending.length < 60) pending.push(candidate);
        return;
      }
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        /* ignore */
      }
    },

    close() {
      pending.length = 0;
      try {
        pc.close();
      } catch {
        /* ignore */
      }
    },
  };
}
