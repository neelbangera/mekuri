import assert from "node:assert/strict";
import { test } from "node:test";
import { TurnDetector, dwellFor } from "../src/turn-detector.js";
import { CAMERAS, run } from "./simulate.js";

const TOP_RIGHT = [0.8, 0.15];
const MIDDLE = [0.5, 0.5];
const LAST = [0.2, 0.85];

// Plays [point, ms] steps at 30 fps. Returns when the page turned, or null.
function play(detector, steps, start = 0) {
  let t = start;
  for (const [point, ms] of steps)
    for (const end = t + ms; t < end; t += 1000 / 30) {
      const [u, v] = point ?? [null, null];
      if (detector.update({ t, u, v }).turn) return t;
    }
  return null;
}

test("turns after reading down to the last panel", () => {
  const at = play(new TurnDetector(), [[TOP_RIGHT, 1500], [MIDDLE, 1500], [LAST, 5000]]);
  assert.ok(at > 3500 && at < 6000, `turned at ${at}`);
});

test("a quick look at the last panel does not turn the page", () => {
  const steps = [[TOP_RIGHT, 1500], [MIDDLE, 1500], [LAST, 600], [TOP_RIGHT, 2000]];
  assert.equal(play(new TurnDetector(), steps), null);
});

test("looking back up while it is about to turn cancels it", () => {
  const detector = new TurnDetector();
  play(detector, [[TOP_RIGHT, 1500], [MIDDLE, 1500]]);
  let t = 3000;
  let result;
  do result = detector.update({ t: (t += 33), u: LAST[0], v: LAST[1] });
  while (result.phase !== "turning");
  assert.equal(play(detector, [[TOP_RIGHT, 1000]], t), null);
  assert.equal(detector.dwellMs, 0);
});

test("starting at the bottom does not turn a fresh page straight away", () => {
  const at = play(new TurnDetector(), [[LAST, 8000]]);
  assert.equal(at, null);
});

test("a reader who never reads top to bottom is not stuck forever", () => {
  assert.ok(play(new TurnDetector(), [[LAST, 20000]]) > 9000);
});

test("blinks pause the wait, closed eyes cancel it", () => {
  const read = [[TOP_RIGHT, 1500], [MIDDLE, 1500], [LAST, 600]];
  const blink = play(new TurnDetector(), [...read, [null, 200], [LAST, 5000]]);
  const plain = play(new TurnDetector(), [...read, [LAST, 5000]]);
  assert.ok(Math.abs(blink - plain - 200) < 80, `${blink} against ${plain}`);
  assert.equal(play(new TurnDetector(), [...read, [null, 60000]]), null);
});

test("a gap in the samples does not count as waiting", () => {
  const detector = new TurnDetector();
  play(detector, [[TOP_RIGHT, 1500], [MIDDLE, 1500], [LAST, 200]]);
  assert.equal(detector.update({ t: 600000, u: LAST[0], v: LAST[1] }).turn, false);
});

test("turns only once per page", () => {
  const detector = new TurnDetector();
  const at = play(detector, [[TOP_RIGHT, 1500], [MIDDLE, 1500], [LAST, 5000]]);
  assert.equal(play(detector, [[LAST, 10000]], at + 33), null);
  detector.startPage();
  assert.ok(play(detector, [[TOP_RIGHT, 1500], [MIDDLE, 1500], [LAST, 5000]], at + 20000));
});

test("left-to-right comics end at the bottom right", () => {
  const read = [[[0.2, 0.15], 1500], [MIDDLE, 1500]];
  const ltr = () => new TurnDetector({ rtl: false });
  assert.ok(play(ltr(), [...read, [[0.8, 0.85], 5000]]));
  assert.equal(play(ltr(), [...read, [[0.2, 0.85], 5000]]), null);
});

test("a spread does not turn at the bottom of its first page", () => {
  const detector = new TurnDetector();
  detector.startPage({ spread: true });
  const firstPage = [[[0.8, 0.2], 1500], [[0.75, 0.8], 5000]];
  assert.equal(play(detector, firstPage), null);
  assert.ok(play(detector, [[[0.3, 0.2], 1500], [[0.12, 0.85], 6000]], 6500));
});

test("slower readers get longer on the last panel", () => {
  const wait = (ms) => {
    const at = play(new TurnDetector(), [[TOP_RIGHT, ms], [MIDDLE, ms], [LAST, 9000]]);
    return at - 2 * ms;
  };
  assert.ok(wait(4000) > wait(1200) + 800);
});

// These hold the simulated results in place so a change that makes page turns
// worse fails here. They describe the pretend reader, not real people.
for (const layout of ["sixGrid", "fourRows", "mixed", "bigLast"])
  test(`simulated readers: ${layout}`, () => {
    const good = run({ layout, ...CAMERAS["good calibration"] });
    assert.ok(good.early <= 0.06 && good.missed <= 0.01, JSON.stringify(good));
    const typical = run({ layout, ...CAMERAS["typical webcam"] });
    assert.ok(typical.early <= 0.1 && typical.missed <= 0.03, JSON.stringify(typical));
    assert.ok(typical.waitMs < 2500, JSON.stringify(typical));
  });

// One big picture has no reading order to follow, so splash pages do worse.
test("simulated readers: splash", () => {
  const good = run({ layout: "splash", ...CAMERAS["good calibration"] });
  assert.ok(good.early <= 0.12 && good.missed <= 0.02, JSON.stringify(good));
  const typical = run({ layout: "splash", ...CAMERAS["typical webcam"] });
  assert.ok(typical.early <= 0.12 && typical.missed <= 0.12, JSON.stringify(typical));
});

test("simulated readers: left to right matches right to left", () => {
  const result = run({ layout: "sixGrid", settings: { rtl: false }, ...CAMERAS["typical webcam"] });
  assert.ok(result.early <= 0.1 && result.missed <= 0.03, JSON.stringify(result));
});

test("post-turn bottom-left carryover moving up does not fake downward travel", () => {
  const detector = new TurnDetector();
  // Eyes linger at previous page's bottom-left for 350ms, then jump up to top-right.
  play(detector, [[LAST, 350], [TOP_RIGHT, 1900]]);
  assert.equal(detector.armed, false, "upward jump should not arm the page");
});

test("endZone mirrors between RTL and LTR and narrows for spreads", () => {
  const detector = new TurnDetector({ rtl: true });
  assert.equal(detector.endZone.left, 0);
  assert.equal(detector.endZone.right, 0.5);
  detector.startPage({ spread: true });
  assert.equal(detector.endZone.right, 0.28);
  detector.configure({ rtl: false });
  assert.equal(detector.endZone.left, 0.72);
  assert.equal(detector.endZone.right, 1);
});

test("the whole patience slider changes the wait", () => {
  const waits = [0.5, 1, 1.4, 2, 2.5, 3].map((patience) => dwellFor({ patience }, 10000));
  waits.slice(1).forEach((wait, i) => assert.ok(wait > waits[i] + 100, waits.join()));
});
