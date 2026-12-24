// npm run simulate: reads a few thousand pretend pages and reports how often
// the page turned too early, how long it kept a finished reader waiting, and
// how often it never turned at all.
import { pathToFileURL } from "node:url";
import { DEFAULTS, TurnDetector } from "../src/turn-detector.js";
import { LAYOUTS, random, readPage } from "./synthetic-reader.js";

// A turn this close to the end is not one a reader would call early.
const EARLY_SLACK_MS = 300;

export function run({ pages = 400, layout, settings = {}, seed = 1, ...reader }) {
  const rng = random(seed);
  const waits = [];
  let early = 0;
  let missed = 0;
  for (let i = 0; i < pages; i++) {
    const rtl = settings.rtl ?? true;
    const { samples, finishedAt } = readPage({
      layout: LAYOUTS[layout], rng, rtl, pace: rng.between(0.7, 1.5), ...reader,
    });
    const detector = new TurnDetector(settings);
    const turned = samples.find((s) => detector.update(s).turn);
    if (!turned) missed++;
    else if (turned.t < finishedAt - EARLY_SLACK_MS) early++;
    else waits.push(turned.t - finishedAt);
  }
  waits.sort((a, b) => a - b);
  return {
    early: early / pages,
    missed: missed / pages,
    waitMs: waits[waits.length >> 1] ?? NaN,
    waitP90Ms: waits[Math.floor(waits.length * 0.9)] ?? NaN,
  };
}

export const CAMERAS = {
  "good calibration": { noise: 0.05, bias: 0.04 },
  "typical webcam": { noise: 0.09, bias: 0.08 },
  "poor webcam": { noise: 0.14, bias: 0.14 },
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const patience = Number(process.argv[2] ?? DEFAULTS.patience);
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  const rows = [];
  for (const [camera, reader] of Object.entries(CAMERAS))
    for (const layout of Object.keys(LAYOUTS)) {
      const r = run({ layout, settings: { patience }, ...reader });
      rows.push({
        camera, layout, "too early": pct(r.early), "never turned": pct(r.missed),
        "median wait": `${(r.waitMs / 1000).toFixed(1)}s`,
        "90th pct wait": `${(r.waitP90Ms / 1000).toFixed(1)}s`,
      });
    }
  console.table(rows);
}
