// Turns face landmarks into a point on the screen.
//
// Each frame becomes a short feature vector (where the irises sit inside the
// eyes, plus head pose). Calibration records those vectors while the reader
// looks at known dots, and ridge regression learns the mapping. Everything in
// this file is plain maths with no DOM, so it can be tested without a camera.

// MediaPipe face mesh indices. Corners are ordered left to right in the image.
const EYES = [
  { a: 33, b: 133, top: 159, bottom: 145, iris: 468 },
  { a: 362, b: 263, top: 386, bottom: 374, iris: 473 },
];
const FACE = { nose: 1, left: 234, right: 454, top: 10, bottom: 152 };

// How much each feature plausibly varies. Used as a floor when standardising:
// a reader who holds perfectly still during calibration gives head features
// almost no variance, and dividing by that would make later movement explode.
const FEATURE_FLOOR = [
  0.03, 0.02, 0.05, // first eye: iris across, iris down, openness
  0.03, 0.02, 0.05, // second eye
  0.15, 0.15, // look direction from blendshapes: across, down
  0.03, 0.03, 0.05, // head yaw, pitch, roll
  0.04, 0.04, 0.03, // face position and size in frame
];

const LAMBDAS = [0.3, 1, 3, 10, 30, 100, 300];

/**
 * @param landmarks 478 normalised points from FaceLandmarker
 * @param aspect video width / height, to undo the normalisation
 * @param shapes map of blendshape name to score
 */
export function extractFeatures(landmarks, aspect, shapes = {}) {
  const at = (i) => ({ x: landmarks[i].x * aspect, y: landmarks[i].y });
  const features = [];

  for (const eye of EYES) {
    const a = at(eye.a);
    const b = at(eye.b);
    const iris = at(eye.iris);
    const width = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    const ex = { x: (b.x - a.x) / width, y: (b.y - a.y) / width };
    const dx = iris.x - (a.x + b.x) / 2;
    const dy = iris.y - (a.y + b.y) / 2;
    const top = at(eye.top);
    const bottom = at(eye.bottom);
    features.push(
      (dx * ex.x + dy * ex.y) / width,
      (dy * ex.x - dx * ex.y) / width,
      Math.hypot(bottom.x - top.x, bottom.y - top.y) / width,
    );
  }

  const s = (name) => shapes[name] ?? 0;
  features.push(
    (s("eyeLookOutLeft") - s("eyeLookInLeft") +
      s("eyeLookInRight") - s("eyeLookOutRight")) / 2,
    (s("eyeLookDownLeft") + s("eyeLookDownRight") -
      s("eyeLookUpLeft") - s("eyeLookUpRight")) / 2,
  );

  const nose = at(FACE.nose);
  const left = at(FACE.left);
  const right = at(FACE.right);
  const top = at(FACE.top);
  const bottom = at(FACE.bottom);
  const faceWidth = Math.hypot(right.x - left.x, right.y - left.y) || 1e-6;
  const faceHeight = Math.hypot(bottom.x - top.x, bottom.y - top.y) || 1e-6;
  features.push(
    (nose.x - (left.x + right.x) / 2) / faceWidth,
    (nose.y - (top.y + bottom.y) / 2) / faceHeight,
    Math.atan2(right.y - left.y, right.x - left.x),
    (left.x + right.x) / 2,
    (top.y + bottom.y) / 2,
    faceWidth,
  );
  return features;
}

/** 0 is wide open, 1 is shut. Both eyes have to close, so winks do not count. */
export function blinkScore(shapes = {}) {
  return Math.min(shapes.eyeBlinkLeft ?? 0, shapes.eyeBlinkRight ?? 0);
}

export function median(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Solves A x = b for symmetric positive definite A, with two right-hand sides.
function solve(A, bx, by) {
  const n = A.length;
  const m = A.map((row, i) => [...row, bx[i], by[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++)
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / m[col][col];
      if (f === 0) continue;
      for (let c = col; c < n + 2; c++) m[r][c] -= f * m[col][c];
    }
  }
  const x = new Array(n);
  const y = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sx = m[r][n];
    let sy = m[r][n + 1];
    for (let c = r + 1; c < n; c++) {
      sx -= m[r][c] * x[c];
      sy -= m[r][c] * y[c];
    }
    x[r] = sx / m[r][r];
    y[r] = sy / m[r][r];
  }
  return { x, y };
}

function fitRidge(samples, lambda) {
  const n = samples.length;
  const d = samples[0].features.length;
  const mean = new Array(d).fill(0);
  for (const s of samples) s.features.forEach((f, i) => (mean[i] += f / n));
  const variance = new Array(d).fill(0);
  for (const s of samples)
    s.features.forEach((f, i) => (variance[i] += (f - mean[i]) ** 2 / n));
  const scale = variance.map((v, i) =>
    Math.max(Math.sqrt(v), FEATURE_FLOOR[i] ?? 1e-3),
  );
  const mx = samples.reduce((sum, s) => sum + s.x, 0) / n;
  const my = samples.reduce((sum, s) => sum + s.y, 0) / n;

  const A = Array.from({ length: d }, () => new Array(d).fill(0));
  const bx = new Array(d).fill(0);
  const by = new Array(d).fill(0);
  for (const s of samples) {
    const z = s.features.map((f, i) => (f - mean[i]) / scale[i]);
    for (let i = 0; i < d; i++) {
      for (let j = 0; j < d; j++) A[i][j] += z[i] * z[j];
      bx[i] += z[i] * (s.x - mx);
      by[i] += z[i] * (s.y - my);
    }
  }
  for (let i = 0; i < d; i++) A[i][i] += lambda;
  const w = solve(A, bx, by);

  return (features) => {
    let x = mx;
    let y = my;
    for (let i = 0; i < d; i++) {
      const z = (features[i] - mean[i]) / scale[i];
      x += w.x[i] * z;
      y += w.y[i] * z;
    }
    return { x, y };
  };
}

// Drop blinks and glances away from one dot's worth of samples.
function cleanGroup(group) {
  const blink = median(group.map((s) => s.blink ?? 0));
  const open = group.filter((s) => (s.blink ?? 0) <= blink + 0.2);
  const d = open[0].features.length;
  const centre = Array.from({ length: d }, (_, i) =>
    median(open.map((s) => s.features[i])),
  );
  const distance = (s) =>
    Math.sqrt(
      s.features.reduce(
        (sum, f, i) => sum + ((f - centre[i]) / (FEATURE_FLOOR[i] ?? 1)) ** 2,
        0,
      ),
    );
  const distances = open.map(distance);
  const limit = Math.max(1, 3 * median(distances));
  return open.filter((_, i) => distances[i] <= limit);
}

/**
 * Learns features -> screen position.
 * @param groups one entry per calibration dot: { x, y, samples: [{features, blink}] }
 * @returns { predict, errorPx, blinkLimit }. errorPx is the median miss on dots
 *   the model was not shown, so it is an honest estimate and not a training fit.
 */
export function calibrate(groups) {
  const usable = groups
    .filter((g) => g.samples.length >= 5)
    .map((g) =>
      cleanGroup(g.samples).map((s) => ({ ...s, x: g.x, y: g.y })),
    );
  if (usable.length < 5)
    throw new Error("Could not see your eyes for enough of the dots.");

  let best = null;
  for (const lambda of LAMBDAS) {
    const errors = usable.map((held, i) => {
      const predict = fitRidge(usable.filter((_, j) => j !== i).flat(), lambda);
      const points = held.map((s) => predict(s.features));
      return Math.hypot(
        median(points.map((p) => p.x)) - held[0].x,
        median(points.map((p) => p.y)) - held[0].y,
      );
    });
    const score = errors.reduce((a, b) => a + b, 0) / errors.length;
    if (!best || score < best.score)
      best = { lambda, score, errorPx: median(errors) };
  }

  // Looking down narrows the eyes and raises the blink score, so the cut-off
  // has to sit above whatever this reader's eyes do at the bottom of the screen.
  const highest = Math.max(
    ...usable.map((g) => median(g.map((s) => s.blink ?? 0))),
  );
  return {
    predict: fitRidge(usable.flat(), best.lambda),
    errorPx: best.errorPx,
    blinkLimit: Math.min(0.95, Math.max(0.55, highest + 0.15)),
  };
}

/** One Euro filter: steady while the eye rests, quick when it jumps. */
export class OneEuro {
  constructor({ minCutoff = 1.2, beta = 3, dCutoff = 1 } = {}) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.reset();
  }

  reset() {
    this.t = null;
    this.value = null;
    this.speed = 0;
  }

  next(value, t) {
    if (this.t === null) {
      this.t = t;
      this.value = value;
      return value;
    }
    const dt = Math.max(1, t - this.t) / 1000;
    this.t = t;
    const alpha = (cutoff) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    const speed = (value - this.value) / dt;
    this.speed += alpha(this.dCutoff) * (speed - this.speed);
    const a = alpha(this.minCutoff + this.beta * Math.abs(this.speed));
    this.value += a * (value - this.value);
    return this.value;
  }
}
