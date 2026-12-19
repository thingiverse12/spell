// On-device nudity guard.
//
// This is a heuristic, not a classifier. It looks for a large, smooth,
// skin-coloured area in the middle of the frame and steps aside for frames
// that look like a close-up face (eyes and mouth leave two or three small,
// dark blobs inside the skin-coloured area).
//
// Everything happens locally on a 64×48 copy of the frame. No pixels ever
// leave the browser, and the result is only used to blur the picture and let
// the viewer move on. It will miss things and it will sometimes be wrong —
// which is why it blurs instead of accusing anyone.

const WIDTH = 64;
const HEIGHT = 48;
const SAMPLES_BEFORE_ALERT = 4; // ~3 s at one sample every 700 ms
const DARK_LUMA = 55;

function blobAt(data, mask, luma, width, height, start, seen) {
  const stack = new Int32Array(width * height);
  const total = width * height;
  let top = 0;
  stack[top++] = start;
  seen[start] = 1;

  let size = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let border = false;
  let skinEdges = 0;
  let edges = 0;

  while (top) {
    const index = stack[--top];
    const x = index % width;
    const y = (index / width) | 0;
    size += 1;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border = true;

    const neighbours = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbours) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const n = ny * width + nx;
      if (mask[n]) {
        edges += 1;
        skinEdges += 1;
        continue;
      }
      if (seen[n]) continue;
      if (luma[n] > DARK_LUMA) {
        edges += 1;
        continue;
      }
      seen[n] = 1;
      stack[top++] = n;
    }
  }

  return {
    size,
    border,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    skinShare: skinEdges / Math.max(1, edges),
    maxArea: total * 0.25,
  };
}

export function analyseFrame(data, width, height) {
  const total = width * height;
  if (!data || data.length < total * 4) {
    return { verdict: 'clear', skinRatio: 0, centerRatio: 0, blobs: 0, meanLuma: 0 };
  }

  const mask = new Uint8Array(total);
  const luma = new Float32Array(total);
  const x0 = Math.floor(width * 0.2);
  const x1 = Math.ceil(width * 0.8);
  const y0 = Math.floor(height * 0.2);
  const y1 = Math.ceil(height * 0.8);

  let skinCount = 0;
  let centerSkin = 0;
  let centerTotal = 0;
  let lumaSum = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const i = index * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      const yv = 0.299 * r + 0.587 * g + 0.114 * b;
      luma[index] = yv;
      lumaSum += yv;

      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

      const skin =
        yv > 60 &&
        cr > 136 &&
        cr < 178 &&
        cb > 88 &&
        cb < 132 &&
        r > 95 &&
        g > 40 &&
        b > 20 &&
        max - min > 18 &&
        Math.abs(r - g) > 12 &&
        r > g &&
        r > b;

      if (skin) {
        mask[index] = 1;
        skinCount += 1;
      }

      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        centerTotal += 1;
        if (skin) centerSkin += 1;
      }
    }
  }

  // Small dark islands surrounded by skin: eyes and mouth.
  const seen = new Uint8Array(total);
  const holes = [];
  for (let start = 0; start < total; start++) {
    if (seen[start] || mask[start] || luma[start] > DARK_LUMA) continue;
    const blob = blobAt(data, mask, luma, width, height, start, seen);
    if (blob.border || blob.size < 4 || blob.size > blob.maxArea) continue;
    if (blob.skinShare < 0.5) continue;
    holes.push(blob);
  }

  // Two similar blobs side by side, or three blobs in a column: a face.
  let faceLike = false;
  for (let a = 0; a < holes.length && !faceLike; a++) {
    for (let b = a + 1; b < holes.length && !faceLike; b++) {
      const first = holes[a];
      const second = holes[b];
      const sameRow = Math.abs(first.cy - second.cy) <= height * 0.18;
      const similar = Math.max(first.size, second.size) <= Math.min(first.size, second.size) * 2.5;
      if (sameRow && similar) faceLike = true;
    }
  }
  if (holes.length >= 3) faceLike = true;

  const skinRatio = skinCount / total;
  const centerRatio = centerSkin / Math.max(1, centerTotal);
  const meanLuma = lumaSum / total;

  let verdict = 'clear';
  if (meanLuma >= 25 && skinRatio >= 0.28 && !faceLike) {
    if (centerRatio >= 0.6 && skinRatio >= 0.42) verdict = 'explicit';
    else if (centerRatio >= 0.45 && skinRatio >= 0.3) verdict = 'suspicious';
  }

  return { verdict, skinRatio, centerRatio, blobs: holes.length, meanLuma };
}

/** Counts bad frames in a row; only a sustained patch of skin raises the alarm. */
export class VisualGuard {
  constructor({ hitsRequired = SAMPLES_BEFORE_ALERT } = {}) {
    this.hitsRequired = hitsRequired;
    this.hits = 0;
    this.alerted = false;
  }

  push(result) {
    const bad = result?.verdict === 'explicit' || result?.verdict === 'suspicious';
    this.hits = bad ? this.hits + 1 : 0;
    if (this.hits >= this.hitsRequired) this.alerted = true;
    return this.alerted;
  }

  reset() {
    this.hits = 0;
    this.alerted = false;
  }
}

/** Browser helper: copies a video frame into a tiny canvas and returns pixels. */
export function createSampler() {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  return (video) => {
    if (!ctx || !video || video.readyState < 2 || !video.videoWidth) return null;
    try {
      ctx.drawImage(video, 0, 0, WIDTH, HEIGHT);
      return ctx.getImageData(0, 0, WIDTH, HEIGHT);
    } catch {
      return null;
    }
  };
}

export const FRAME = { width: WIDTH, height: HEIGHT };
