// A pretend reader. It walks the panels of a page with fixations, saccades,
// blinks, look-backs and look-aheads, then adds webcam-grade error on top.
// Because we wrote the script, we know exactly when the reader really finished.

export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () =>
    Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const between = (lo, hi) => lo + (hi - lo) * next();
  return { next, normal, between };
}

// Panels in reading order as [left, top, width, height] on a right-to-left page.
export const LAYOUTS = {
  sixGrid: [
    [0.5, 0, 0.5, 0.33], [0, 0, 0.5, 0.33],
    [0.5, 0.33, 0.5, 0.33], [0, 0.33, 0.5, 0.33],
    [0.5, 0.66, 0.5, 0.34], [0, 0.66, 0.5, 0.34],
  ],
  fourRows: [
    [0, 0, 1, 0.25], [0, 0.25, 1, 0.25], [0, 0.5, 1, 0.25], [0, 0.75, 1, 0.25],
  ],
  mixed: [
    [0.35, 0, 0.65, 0.4], [0, 0, 0.35, 0.4],
    [0, 0.4, 1, 0.25],
    [0.6, 0.65, 0.4, 0.35], [0, 0.65, 0.6, 0.35],
  ],
  bigLast: [
    [0.5, 0, 0.5, 0.3], [0, 0, 0.5, 0.3], [0, 0.3, 1, 0.7],
  ],
  splash: [[0, 0, 1, 1]],
};

/**
 * @returns {{ samples: {t,u,v}[], finishedAt: number }} gaze at 30 fps. After
 *   finishing, the reader keeps looking at the last panel, waiting for the turn.
 */
export function readPage({
  layout, rng, pace = 1, noise = 0.07, bias = 0.06, lookAhead = 0.25,
  rtl = true, lingerMs = 8000,
}) {
  const fixations = [];
  let clock = 0;
  const look = (u, v, ms) => {
    fixations.push({ u, v, from: clock, to: clock + ms });
    clock += ms;
  };
  const inside = ([x, y, w, h], fu, fv) => [x + w * fu, y + h * fv];

  layout.forEach((panel, index) => {
    // Bigger panels hold more to look at.
    const count = Math.max(
      2, Math.round(rng.between(3, 7) * (0.6 + 2.2 * panel[2] * panel[3])),
    );
    for (let i = 0; i < count; i++) {
      const progress = (i + 0.5) / count;
      const [u, v] = inside(
        panel,
        1 - progress * 0.8 - 0.1 + rng.between(-0.12, 0.12),
        0.2 + progress * 0.6 + rng.between(-0.15, 0.15),
      );
      look(u, v, rng.between(180, 420) * pace);
    }
    const isLast = index === layout.length - 1;
    if (!isLast && rng.next() < lookAhead) {
      const [u, v] = inside(layout.at(-1), 0.4, 0.6);
      look(u, v, rng.between(250, 700));
    }
    if (index > 0 && !isLast && rng.next() < 0.15) {
      const [u, v] = inside(layout[index - 1], 0.5, 0.5);
      look(u, v, rng.between(200, 500));
    }
  });

  const finishedAt = clock;
  while (clock < finishedAt + lingerMs) {
    const [u, v] = inside(
      layout.at(-1), rng.between(0.1, 0.5), rng.between(0.5, 0.95),
    );
    look(u, v, rng.between(250, 600));
  }

  // Calibration is off by a fixed amount, and on top of that the estimate
  // wobbles slowly (head movement) and quickly (per-frame noise).
  const off = { u: rng.normal() * bias, v: rng.normal() * bias };
  const wobble = { u: 0, v: 0 };
  let nextBlink = rng.between(1000, 5000);
  const samples = [];
  let i = 0;
  for (let t = 0; t < clock; t += 1000 / 30) {
    while (fixations[i].to <= t && i < fixations.length - 1) i++;
    wobble.u = wobble.u * 0.85 + rng.normal() * noise * 0.5;
    wobble.v = wobble.v * 0.85 + rng.normal() * noise * 0.5;
    if (t > nextBlink + 180) nextBlink = t + rng.between(2000, 6000);
    if (t >= nextBlink) {
      samples.push({ t, u: null, v: null });
      continue;
    }
    const u = fixations[i].u + off.u + wobble.u;
    const v = fixations[i].v + off.v + wobble.v;
    samples.push({ t, u: rtl ? u : 1 - u, v });
  }
  return { samples, finishedAt };
}
