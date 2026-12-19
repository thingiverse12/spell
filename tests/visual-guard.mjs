// Synthetic frames for the on-device nudity guard.

import assert from 'node:assert/strict';

import { analyseFrame, VisualGuard, FRAME } from '../src/visual-guard.js';

const { width: W, height: H } = FRAME;

const test = (name, fn) => {
  fn();
  console.log(`ok  ${name}`);
};

function frame(fill = [40, 40, 44]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = fill[0];
    data[i * 4 + 1] = fill[1];
    data[i * 4 + 2] = fill[2];
    data[i * 4 + 3] = 255;
  }
  return data;
}

function paint(data, x0, y0, x1, y1, [r, g, b]) {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
      const i = (y * W + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
}

function disc(data, cx, cy, radius, [r, g, b]) {
  for (let y = cy - radius; y <= cy + radius; y++) {
    for (let x = cx - radius; x <= cx + radius; x++) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
      const i = (y * W + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
}

const SKIN = [205, 155, 125];
const DARK = [10, 10, 12];

test('a dark room is clear', () => {
  assert.equal(analyseFrame(frame(), W, H).verdict, 'clear');
});

test('a small face in a dark room is clear', () => {
  const data = frame();
  paint(data, 22, 14, 42, 36, SKIN);
  disc(data, 28, 22, 2, DARK);
  disc(data, 36, 22, 2, DARK);
  paint(data, 30, 30, 34, 31, DARK);
  const result = analyseFrame(data, W, H);
  assert.equal(result.verdict, 'clear', `skin ${result.skinRatio.toFixed(2)}`);
});

test('a close-up face filling the frame is clear', () => {
  const data = frame(SKIN);
  disc(data, 20, 18, 5, DARK);
  disc(data, 44, 18, 5, DARK);
  paint(data, 26, 32, 38, 35, DARK);
  const result = analyseFrame(data, W, H);
  assert.equal(result.verdict, 'clear', `blobs ${result.blobs}`);
});

test('a bare torso filling the frame is flagged', () => {
  const data = frame(SKIN);
  const result = analyseFrame(data, W, H);
  assert.equal(result.verdict, 'explicit');
  assert.ok(result.centerRatio > 0.9);
});

test('skin with a couple of dark spots away from each other is still flagged', () => {
  const data = frame(SKIN);
  disc(data, 8, 8, 3, DARK);
  disc(data, 56, 40, 3, DARK);
  assert.equal(analyseFrame(data, W, H).verdict, 'explicit');
});

test('a black frame with skin patches is clear (camera off)', () => {
  const data = frame();
  paint(data, 0, 0, W, 12, SKIN);
  assert.equal(analyseFrame(data, W, H).verdict, 'clear');
});

test('one bad frame is not enough to blur the call', () => {
  const guard = new VisualGuard({ hitsRequired: 3 });
  assert.equal(guard.push({ verdict: 'explicit' }), false);
  assert.equal(guard.push({ verdict: 'explicit' }), false);
  assert.equal(guard.push({ verdict: 'clear' }), false);
  assert.equal(guard.push({ verdict: 'explicit' }), false);
  assert.equal(guard.push({ verdict: 'suspicious' }), false);
  assert.equal(guard.push({ verdict: 'explicit' }), true);
  assert.equal(guard.alerted, true);
});

test('guard resets with the call', () => {
  const guard = new VisualGuard({ hitsRequired: 2 });
  guard.push({ verdict: 'explicit' });
  guard.push({ verdict: 'explicit' });
  assert.equal(guard.alerted, true);
  guard.reset();
  assert.equal(guard.alerted, false);
  assert.equal(guard.push({ verdict: 'explicit' }), false);
});

test('a missing or broken frame never raises the alarm', () => {
  assert.equal(analyseFrame(null, W, H).verdict, 'clear');
  assert.equal(analyseFrame(new Uint8ClampedArray(10), W, H).verdict, 'clear');
});

console.log('\nvisual guard ok');
