import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GazeFilter,
  OneEuro,
  blinkScore,
  calibrate,
  deserializeModel,
  extractFeatures,
} from "../src/gaze-model.js";
import { brightShare } from "../src/glare.js";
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

test("calibrated models serialise and restore identically", () => {
  const rng = random(7);
  const model = calibrate(record(rng));
  const restored = deserializeModel(JSON.parse(JSON.stringify(model.data)));
  assert.ok(restored);
  assert.equal(restored.blinkLimit, model.blinkLimit);
  assert.equal(restored.errorPx, model.errorPx);
  const sample = face(rng, 420, 710).features;
  const a = model.predict(sample);
  const b = restored.predict(sample);
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-9);
  assert.equal(deserializeModel({ version: 999 }), null);
});

test("uneven frame counts across calibration dots do not skew accuracy", () => {
  const rng = random(8);
  const groups = DOTS.map((dot, idx) => ({
    ...dot,
    samples: Array.from({ length: idx === 0 ? 80 : 12 }, () => face(rng, dot.x, dot.y)),
  }));
  const model = calibrate(groups);
  assert.ok(meanMiss(model, rng) < 95);
});

test("GazeFilter suppresses blink-edge spikes and single-frame glitches", () => {
  const filter = new GazeFilter({ blinkCooldownMs: 100 });
  // Settled near top-right of the page.
  for (let i = 0; i < 6; i++)
    filter.next({ t: i * 33, x: 0.7, y: 0.2, blink: 0.1, blinkLimit: 0.7 });

  // Eyelid starts closing (below blinkLimit, but rising fast) -> dragged down.
  const onset = filter.next({ t: 200, x: 0.2, y: 0.92, blink: 0.52, blinkLimit: 0.7 });
  assert.equal(onset.x, null, "blink onset spike was not blanked");

  // Full blink.
  const shut = filter.next({ t: 233, x: 0.2, y: 0.95, blink: 0.9, blinkLimit: 0.7 });
  assert.equal(shut.x, null);

  // Opening lid inside cooldown window -> still blanked.
  const opening = filter.next({ t: 290, x: 0.2, y: 0.88, blink: 0.35, blinkLimit: 0.7 });
  assert.equal(opening.x, null, "post-blink opening spike was not blanked");

  // After cooldown, normal gaze resumes cleanly.
  const resumed = filter.next({ t: 360, x: 0.7, y: 0.22, blink: 0.1, blinkLimit: 0.7 });
  assert.ok(resumed.y < 0.3, `expected top gaze, got ${resumed.y}`);

  // Single-frame teleport glitch is held back for one frame.
  const glitch = filter.next({ t: 393, x: 0.1, y: 0.95, blink: 0.1, blinkLimit: 0.7 });
  assert.ok(glitch.y < 0.3, `single-frame glitch leaked through: ${glitch.y}`);

  // Back to normal on the next frame -> glitch had zero effect.
  const back = filter.next({ t: 426, x: 0.7, y: 0.22, blink: 0.1, blinkLimit: 0.7 });
  assert.ok(back.y < 0.3);
});

// A reflection makes the tracker guess: that eye's landmarks land at random.
function flare(rng, sample, eyes, flagged = true) {
  const features = [...sample.features];
  for (const eye of eyes)
    for (let i = 0; i < 5; i++) features[eye * 5 + i] += rng.normal() * 0.15;
  for (let i = 10; i < 15; i++) features[i] += rng.normal() * (i < 12 ? 0.3 : 0.02);
  return { ...sample, features, glare: [0, 1].map((e) => flagged && eyes.includes(e)) };
}

test("one flared lens does not spoil the other eye", () => {
  for (const flagged of [true, false]) {
    const rng = random(9);
    const groups = record(rng).map((g) => ({ ...g, samples: g.samples.map((s) => flare(rng, s, [0], flagged)) }));
    const model = calibrate(groups);
    let miss = 0;
    for (let i = 0; i < 200; i++) {
      const [x, y] = [rng.between(0.1, 0.9) * WIDTH, rng.between(0.1, 0.9) * HEIGHT];
      const s = flare(rng, face(rng, x, y), [0], flagged);
      const p = model.predict(s.features, s.glare);
      miss += Math.hypot(p.x - x, p.y - y) / 200;
    }
    assert.ok(miss < 130, `${flagged ? "flagged" : "unflagged"}: ${miss}`);
  }
});

test("glare that appears after calibration switches eye, or pauses", () => {
  const rng = random(10);
  const model = calibrate(record(rng));
  const s = flare(rng, face(rng, 400, 700), [1]);
  const p = model.predict(s.features, s.glare);
  assert.ok(Math.hypot(p.x - 400, p.y - 700) < 200);
  assert.equal(model.predict(s.features, [true, true]), null);
});

test("turning the head works when both lenses are flared", () => {
  const rng = random(11);
  const at = (x, y) => flare(rng, face(rng, x, y, {
    headX: (x / WIDTH - 0.5) * -0.2, headY: (y / HEIGHT - 0.5) * 0.15, jitter: 0.001,
  }), [0, 1]);
  const model = calibrate(DOTS.map((d) => ({ ...d, samples: Array.from({ length: 25 }, () => at(d.x, d.y)) })));
  let miss = 0;
  for (let i = 0; i < 200; i++) {
    const [x, y] = [rng.between(0.1, 0.9) * WIDTH, rng.between(0.1, 0.9) * HEIGHT];
    const s = at(x, y);
    const p = model.predict(s.features, s.glare);
    miss += Math.hypot(p.x - x, p.y - y) / 200;
  }
  assert.ok(miss < 130, String(miss));
});

test("a glint is not glare, a washed-out iris is", () => {
  const size = 24;
  const disc = (radius) => Uint8ClampedArray.from({ length: size * size * 4 }, (_, i) => {
    const p = i >> 2;
    return Math.hypot((p % size) - 8, Math.floor(p / size) - 8) < radius ? 250 : 50;
  });
  assert.ok(brightShare(disc(3), size, 140) < 0.1);
  assert.ok(brightShare(disc(9), size, 140) > 0.3);
});
