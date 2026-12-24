import assert from "node:assert/strict";
import { test } from "node:test";
import { OneEuro, blinkScore, calibrate, extractFeatures } from "../src/gaze-model.js";
import { random } from "./synthetic-reader.js";

const WIDTH = 1440;
const HEIGHT = 900;

// A geometric stand-in for the face tracker: places the landmarks the model
// uses for a given gaze and head position, with landmark jitter.
function face(rng, x, y, { headX = 0, headY = 0, jitter = 0.0004, blink = 0 } = {}) {
  const gx = (x / WIDTH) * 2 - 1;
  const gy = (y / HEIGHT) * 2 - 1;
  const aspect = 16 / 9;
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  const put = (i, px, py) => {
    points[i] = {
      x: (0.89 + headX + px) / aspect + rng.normal() * jitter,
      y: 0.5 + headY + py + rng.normal() * jitter,
    };
  };
  for (const [a, b, top, bottom, iris, cx] of [
    [33, 133, 159, 145, 468, -0.09], [362, 263, 386, 374, 473, 0.09],
  ]) {
    put(a, cx - 0.05, 0);
    put(b, cx + 0.05, 0);
    put(top, cx, -0.02 + gy * 0.004);
    put(bottom, cx, 0.02);
    put(iris, cx - gx * 0.018, gy * 0.008);
  }
  put(1, 0, 0.08);
  put(234, -0.22, 0.03);
  put(454, 0.22, 0.03);
  put(10, 0, -0.25);
  put(152, 0, 0.28);
  const down = Math.max(0, gy) * 0.4;
  const shapes = {
    eyeBlinkLeft: Math.max(blink, down), eyeBlinkRight: Math.max(blink, down),
    eyeLookDownLeft: Math.max(0, gy) * 0.5, eyeLookDownRight: Math.max(0, gy) * 0.5,
    eyeLookUpLeft: Math.max(0, -gy) * 0.3, eyeLookUpRight: Math.max(0, -gy) * 0.3,
    eyeLookOutLeft: Math.max(0, gx) * 0.6, eyeLookInRight: Math.max(0, gx) * 0.6,
    eyeLookInLeft: Math.max(0, -gx) * 0.6, eyeLookOutRight: Math.max(0, -gx) * 0.6,
  };
  return { features: extractFeatures(points, aspect, shapes), blink: blinkScore(shapes) };
}

const DOTS = [0.05, 0.5, 0.95].flatMap((fy) =>
  [0.05, 0.5, 0.95].map((fx) => ({ x: fx * WIDTH, y: fy * HEIGHT })),
);
const record = (rng, spoil = () => ({})) =>
  DOTS.map((dot) => ({
    ...dot,
    samples: Array.from({ length: 25 }, (_, i) => face(rng, dot.x, dot.y, spoil(i))),
  }));

function meanMiss(model, rng, options) {
  let total = 0;
  for (let i = 0; i < 200; i++) {
    const x = rng.between(0.1, 0.9) * WIDTH;
    const y = rng.between(0.1, 0.9) * HEIGHT;
    const p = model.predict(face(rng, x, y, options).features);
    total += Math.hypot(p.x - x, p.y - y) / 200;
  }
  return total;
}

test("learns where the eyes point, including places it was not shown", () => {
  const rng = random(1);
  const model = calibrate(record(rng));
  assert.ok(meanMiss(model, rng) < 90);
  assert.ok(model.errorPx > 0 && model.errorPx < 200, String(model.errorPx));
});

test("blinks and glances away during calibration are ignored", () => {
  const rng = random(2);
  const model = calibrate(record(rng, (i) => (i % 8 === 0 ? { blink: 0.9, jitter: 0.02 } : {})));
  assert.ok(meanMiss(model, rng) < 110);
});

test("moving the head after a perfectly still calibration stays bounded", () => {
  const rng = random(3);
  const model = calibrate(record(rng, () => ({ jitter: 0.0001 })));
  assert.ok(meanMiss(model, rng, { headX: 0.05, headY: 0.03 }) < 250);
});

test("looking down does not count as a blink", () => {
  const rng = random(4);
  const model = calibrate(record(rng));
  assert.ok(face(rng, WIDTH / 2, HEIGHT * 0.95).blink < model.blinkLimit);
  assert.ok(face(rng, WIDTH / 2, HEIGHT / 2, { blink: 0.97 }).blink > model.blinkLimit);
});

test("refuses to calibrate when the eyes were rarely visible", () => {
  const groups = record(random(5)).map((g, i) => (i < 4 ? g : { ...g, samples: [] }));
  assert.throws(() => calibrate(groups), /Could not see your eyes/);
});

test("the filter settles noise but follows a jump", () => {
  const rng = random(6);
  const filter = new OneEuro();
  let t = 0;
  let wobble = 0;
  for (let i = 0; i < 60; i++) {
    const out = filter.next(0.5 + rng.normal() * 0.03, (t += 33));
    if (i > 20) wobble += Math.abs(out - 0.5) / 39;
  }
  assert.ok(wobble < 0.02, String(wobble));
  for (let i = 0; i < 9; i++) filter.next(0.9, (t += 33));
  assert.ok(Math.abs(filter.value - 0.9) < 0.06, String(filter.value));
});
