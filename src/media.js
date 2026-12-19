// Camera + microphone handling, with a friendly Swedish failure story
// and a synthetic "testläge" stream for browsers that block the camera
// (for example inside an embedded preview frame).

const MESSAGES = {
  NotAllowedError: {
    title: 'Kameran är blockerad',
    message:
      'Du behöver tillåta kamera och mikrofon för att kunna videochatta. Klicka på låsikonen i adressfältet, tillåt åtkomst och försök igen.',
  },
  PermissionDeniedError: {
    title: 'Kameran är blockerad',
    message:
      'Du behöver tillåta kamera och mikrofon för att kunna videochatta. Klicka på låsikonen i adressfältet, tillåt åtkomst och försök igen.',
  },
  NotFoundError: {
    title: 'Ingen kamera hittades',
    message: 'Vi hittar ingen kamera eller mikrofon på den här enheten.',
  },
  DevicesNotFoundError: {
    title: 'Ingen kamera hittades',
    message: 'Vi hittar ingen kamera eller mikrofon på den här enheten.',
  },
  NotReadableError: {
    title: 'Kameran används redan',
    message: 'Ett annat program använder kameran just nu. Stäng det och försök igen.',
  },
  TrackStartError: {
    title: 'Kameran används redan',
    message: 'Ett annat program använder kameran just nu. Stäng det och försök igen.',
  },
  OverconstrainedError: {
    title: 'Kameran stöds inte',
    message: 'Din kamera klarar inte inställningarna vi bad om. Prova en annan kamera i inställningarna.',
  },
  SecurityError: {
    title: 'Säker anslutning krävs',
    message: 'Videochatten kräver https. Öppna sidan över en säker anslutning och försök igen.',
  },
};

export function describeMediaError(err) {
  const name = err?.name || 'Error';
  const known = MESSAGES[name];
  if (known) return { name, ...known, canTest: true };
  return {
    name,
    title: 'Kameran kunde inte startas',
    message: 'Något gick fel när vi försökte öppna kameran. Försök igen.',
    canTest: true,
  };
}

export function inFrame() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

const constraintsFor = (options = {}) => {
  const video = options.video === false
    ? false
    : {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: 'user',
        ...(options.videoDeviceId ? { deviceId: { exact: options.videoDeviceId } } : {}),
      };
  const audio = options.audio === false
    ? false
    : {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(options.audioDeviceId ? { deviceId: { exact: options.audioDeviceId } } : {}),
      };
  return { video, audio };
};

export class Media {
  constructor() {
    this.stream = null;
    this.mode = 'idle'; // idle | camera | test
    this.muted = false;
    this.cameraOff = false;
    this.testAnimation = 0;
  }

  get active() {
    return Boolean(this.stream);
  }

  get hasVideo() {
    return Boolean(this.stream?.getVideoTracks().some((t) => t.readyState === 'live'));
  }

  get hasAudio() {
    return Boolean(this.stream?.getAudioTracks().some((t) => t.readyState === 'live'));
  }

  /** Open the real camera. Throws a described error on failure. */
  async open(options = {}) {
    this.release();
    if (!navigator.mediaDevices?.getUserMedia) {
      const err = new Error('getUserMedia saknas');
      err.name = location.protocol === 'https:' ? 'NotFoundError' : 'SecurityError';
      throw describeMediaError(err);
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraintsFor(options));
      this.stream = stream;
      this.mode = 'camera';
      this.muted = false;
      this.cameraOff = false;
      this.applyMute();
      this.applyCamera();
      return stream;
    } catch (err) {
      throw describeMediaError(err);
    }
  }

  /** Synthetic stream so the whole experience can be tried without a camera. */
  synthetic() {
    this.release();
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    const started = performance.now();

    const paint = () => {
      const t = (performance.now() - started) / 1000;
      const g = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
      g.addColorStop(0, `hsl(${(t * 12) % 360} 55% 22%)`);
      g.addColorStop(1, `hsl(${(t * 12 + 90) % 360} 62% 34%)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (let i = 0; i < 5; i++) {
        const x = canvas.width / 2 + Math.cos(t * 0.7 + i) * (160 + i * 30);
        const y = canvas.height / 2 + Math.sin(t * 0.9 + i * 1.3) * (110 + i * 22);
        ctx.beginPath();
        ctx.arc(x, y, 70 + i * 12, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${(t * 30 + i * 60) % 360} 80% 65% / 0.16)`;
        ctx.fill();
      }

      ctx.fillStyle = 'rgba(255,255,255,0.94)';
      ctx.font = '700 54px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('NäraTV', canvas.width / 2, canvas.height / 2 - 18);
      ctx.font = '500 26px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillText('testläge utan kamera', canvas.width / 2, canvas.height / 2 + 30);
      ctx.font = '400 20px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(new Date().toLocaleTimeString('sv-SE'), canvas.width / 2, canvas.height / 2 + 74);

      this.testAnimation = requestAnimationFrame(paint);
    };
    paint();

    this.stream = canvas.captureStream(15);
    this.mode = 'test';
    this.muted = false;
    this.cameraOff = false;
    return this.stream;
  }

  async devices() {
    if (!navigator.mediaDevices?.enumerateDevices) return { cameras: [], microphones: [] };
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return {
        cameras: list.filter((d) => d.kind === 'videoinput'),
        microphones: list.filter((d) => d.kind === 'audioinput'),
      };
    } catch {
      return { cameras: [], microphones: [] };
    }
  }

  applyMute() {
    for (const track of this.stream?.getAudioTracks() || []) track.enabled = !this.muted;
  }

  applyCamera() {
    for (const track of this.stream?.getVideoTracks() || []) track.enabled = !this.cameraOff;
  }

  setMuted(muted) {
    this.muted = muted;
    this.applyMute();
    return this.muted;
  }

  setCameraOff(off) {
    this.cameraOff = off;
    this.applyCamera();
    return this.cameraOff;
  }

  release() {
    cancelAnimationFrame(this.testAnimation);
    this.testAnimation = 0;
    for (const track of this.stream?.getTracks() || []) {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    }
    this.stream = null;
    this.mode = 'idle';
  }
}
