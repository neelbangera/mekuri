import assert from "node:assert/strict";
import { test } from "node:test";
import { TiltDetector } from "../src/tilt.js";
import { random } from "./synthetic-reader.js";

// Plays [degrees, ms] steps at 30 frames a second and returns the turns made.
function play(steps, noise = 0.8) {
  const rng = random(1);
  const detector = new TiltDetector();
  const turns = [];
  let t = 0;
  for (const [tilt, ms] of steps)
    for (const end = t + ms; t < end; t += 33) {
      const { turn } = detector.update({ t, tilt: tilt === null ? null : tilt + rng.normal() * noise });
      if (turn) turns.push(turn);
    }
  return turns;
}

test("each tilt turns once, towards the side tilted to", () => {
  assert.deepEqual(play([[0, 1500], [18, 900], [0, 600], [18, 900], [0, 600], [-18, 900]]), [-1, -1, 1]);
});

test("small movements, quick jerks and a lost face do nothing", () => {
  assert.deepEqual(play([[0, 1500], [7, 2000], [0, 500], [20, 130], [0, 500], [null, 2000], [0, 500]]), []);
});

test("someone who sits with a crooked head still works", () => {
  assert.deepEqual(play([[9, 5000], [27, 900], [9, 600], [-9, 900]]), [-1, 1]);
});

test("slouching into a new posture costs at most one turn", () => {
  assert.deepEqual(play([[0, 1500], [16, 20000], [34, 900]]), [-1, -1]);
});
