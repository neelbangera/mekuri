// Turns face landmarks into a point on the screen.
//
// Each frame becomes a compact feature vector (iris position inside each eye,
// eyelid ratios, MediaPipe look blendshapes, mild quadratic terms, plus head
// pose from the 3D transform matrix or 2D landmarks). Calibration records those
// vectors while the reader looks at known dots, and dot-balanced ridge
// regression learns a serialisable mapping. Plain maths, no DOM.

// MediaPipe face mesh indices. Corners are ordered left to right in the image.
const EYES = [
  { a: 33, b: 133, top: 159, bottom: 145, iris: 468 },
  { a: 362, b: 263, top: 386, bottom: 374, iris: 473 },
];
const FACE = { nose: 1, left: 234, right: 454, top: 10, bottom: 152 };

export const MODEL_VERSION = 3;

// How much each feature plausibly varies. Used as a floor when standardising:
// a reader who holds perfectly still during calibration gives head features
// almost no variance, and dividing by that would make later movement explode.
const FEATURE_FLOOR = [
  0.03, 0.02, 0.05, 0.02, 0.08, // first eye: iris across/down, openness, upper lid, iris-in-lid
  0.03, 0.02, 0.05, 0.02, 0.08, // second eye
  0.15, 0.15,                   // look direction from blendshapes: across, down
  0.006, 0.003, 0.004,          // binocular quadratic terms: avgX^2, avgY^2, avgX*avgY
  0.06, 0.06, 0.06,             // head yaw, pitch, roll
  0.05, 0.05, 0.04,             // head position and scale/depth
];

// Ways of reading the face. Glasses can spoil one eye, the eyelids or both eyes,
// so calibration tries each view and keeps whichever predicts unseen dots best.
// Numbers are positions in the feature vector; `eyes` are the eyes it relies on.
const POSE = [15, 16, 17, 18, 19, 20];
const VIEWS = {
  full: { eyes: [0, 1], use: FEATURE_FLOOR.map((_, i) => i) },
  irises: { eyes: [0, 1], use: [0, 1, 5, 6, ...POSE] },
  right: { eyes: [0], use: [0, 1, 2, 3, 4, ...POSE] },
  left: { eyes: [1], use: [5, 6, 7, 8, 9, ...POSE] },
  head: { eyes: [], use: POSE },
};
// A stand-in view is kept if it is nearly as good as the best one, or good
// enough to read with: a miss under this share of the calibrated height.
const STAND_IN = { ratio: 1.6, share: 0.2 };

// Dot-balanced ridge regularisation grid (total weight = number of dots).
const LAMBDAS = [0.02, 0.06, 0.2, 0.6, 2, 6, 20, 60];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function poseFromMatrix(m) {
  // MediaPipe 4x4 transform matrix: detect column-major vs row-major translation.
  const colMajor = Math.abs(m[14]) > Math.abs(m[11]);
  const r00 = m[0];
  const r10 = colMajor ? m[1] : m[4];
  const r20 = colMajor ? m[2] : m[8];
  const r21 = colMajor ? m[6] : m[9];
  const r22 = m[10];
  const tx = (colMajor ? m[12] : m[3]) / 100;
  const ty = (colMajor ? m[13] : m[7]) / 100;
  const tz = (colMajor ? m[14] : m[11]) / 100;
  const yaw = Math.atan2(-r20, Math.hypot(r21, r22));
  const pitch = Math.atan2(r21, r22);
  const roll = Math.atan2(r10, r00);
  if (![yaw, pitch, roll, tx, ty, tz].every(Number.isFinite)) return null;
  return [yaw, pitch, roll, tx, ty, tz];
}

/**
 * @param landmarks 478 normalised points from FaceLandmarker
 * @param aspect video width / height, to undo the normalisation
 * @param shapes map of blendshape name to score
 * @param matrix optional 16-float facialTransformationMatrix from FaceLandmarker
 */
export function extractFeatures(landmarks, aspect, shapes = {}, matrix = null) {
  const at = (i) => ({ x: landmarks[i].x * aspect, y: landmarks[i].y });
  const features = [];
  const eyeX = [];
  const eyeY = [];

  for (const eye of EYES) {
    const a = at(eye.a);
    const b = at(eye.b);
    const iris = at(eye.iris);
    const top = at(eye.top);
    const bottom = at(eye.bottom);
    const width = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
    const ex = { x: (b.x - a.x) / width, y: (b.y - a.y) / width };
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const dx = iris.x - midX;
    const dy = iris.y - midY;
    const irisX = (dx * ex.x + dy * ex.y) / width;
    const irisY = (dy * ex.x - dx * ex.y) / width;
    const lidSpan = Math.hypot(bottom.x - top.x, bottom.y - top.y);
    const openness = lidSpan / width;
    // Upper-lid height relative to eye corners drops noticeably when looking down.
    const upperLid = ((top.y - midY) * ex.x - (top.x - midX) * ex.y) / width;
    const irisFromTop = (iris.y - top.y) * ex.x - (iris.x - top.x) * ex.y;
    const irisLid = clamp(irisFromTop / Math.max(lidSpan, width * 0.08), -0.5, 1.5);

    eyeX.push(irisX);
    eyeY.push(irisY);
    features.push(irisX, irisY, openness, upperLid, irisLid);
  }

  const s = (name) => shapes[name] ?? 0;
  features.push(
    (s("eyeLookOutLeft") - s("eyeLookInLeft") +
      s("eyeLookInRight") - s("eyeLookOutRight")) / 2,
    (s("eyeLookDownLeft") + s("eyeLookDownRight") -
      s("eyeLookUpLeft") - s("eyeLookUpRight")) / 2,
  );

  // Mild binocular quadratic terms capture eyeball-to-screen curvature.
  const avgX = (eyeX[0] + eyeX[1]) / 2;
  const avgY = (eyeY[0] + eyeY[1]) / 2;
  features.push(avgX * avgX, avgY * avgY, avgX * avgY);

  const pose3d = matrix?.length === 16 ? poseFromMatrix(matrix) : null;
  if (pose3d) {
    features.push(...pose3d);
  } else {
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
  }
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

function makePredictor({ use, mean, scale, mx, my, wx, wy }) {
  const d = use.length;
  return (features) => {
    let x = mx;
    let y = my;
    for (let i = 0; i < d; i++) {
      const z = (features[use[i]] - mean[i]) / scale[i];
      x += wx[i] * z;
      y += wy[i] * z;
    }
    return { x, y };
  };
}

// Dot-balanced ridge regression: every calibration dot has equal total weight
// (1.0), so frame-rate variations never skew calibration or regularisation.
function fitRidgeParams(groups, lambda, use) {
  const weighted = [];
  for (const group of groups) {
    const w = 1 / group.length;
    for (const sample of group)
      weighted.push({ x: sample.x, y: sample.y, w, features: use.map((i) => sample.features[i]) });
  }
  const totalW = groups.length;
  const d = weighted[0].features.length;
  const mean = new Array(d).fill(0);
  for (const s of weighted)
    for (let i = 0; i < d; i++) mean[i] += (s.features[i] * s.w) / totalW;

  const variance = new Array(d).fill(0);
  for (const s of weighted)
    for (let i = 0; i < d; i++)
      variance[i] += ((s.features[i] - mean[i]) ** 2 * s.w) / totalW;

  const scale = variance.map((v, i) =>
    Math.max(Math.sqrt(v), FEATURE_FLOOR[use[i]]),
  );
  const mx = weighted.reduce((sum, s) => sum + s.x * s.w, 0) / totalW;
  const my = weighted.reduce((sum, s) => sum + s.y * s.w, 0) / totalW;

  const A = Array.from({ length: d }, () => new Array(d).fill(0));
  const bx = new Array(d).fill(0);
  const by = new Array(d).fill(0);
  for (const s of weighted) {
    const z = s.features.map((f, i) => (f - mean[i]) / scale[i]);
    for (let i = 0; i < d; i++) {
      const zw = z[i] * s.w;
      for (let j = 0; j < d; j++) A[i][j] += zw * z[j];
      bx[i] += zw * (s.x - mx);
      by[i] += zw * (s.y - my);
    }
  }
  for (let i = 0; i < d; i++) A[i][i] += lambda;
  const w = solve(A, bx, by);
  return { use, mean, scale, mx, my, wx: w.x, wy: w.y };
}

/** Drop blinks, residual saccade settling, and glances away from one dot's samples. */
export function cleanSamples(group) {
  if (!group.length) return [];
  // Trim the first two frames when enough exist, in case the eye was still arriving.
  const settled = group.length >= 8 ? group.slice(2) : group;
  const blink = median(settled.map((s) => s.blink ?? 0));
  const strict = settled.filter((s) => (s.blink ?? 0) <= Math.min(0.75, blink + 0.18));
  const open = strict.length >= 4
    ? strict
    : settled.filter((s) => (s.blink ?? 0) <= blink + 0.2);
  if (!open.length) return settled;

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
  const limit = Math.max(1, 2.8 * median(distances));
  const kept = open.filter((_, i) => distances[i] <= limit);
  return kept.length >= 3 ? kept : open;
}

// Leave-one-dot-out error for one view, at its best regularisation.
function fitView(name, groups, clear) {
  const { eyes, use } = VIEWS[name];
  const dots = groups
    .map((g) => ({
      ...g,
      samples: clear ? g.samples.filter((s) => !eyes.some((e) => s.glare?.[e])) : g.samples,
    }))
    .filter((g) => g.samples.length >= 5)
    .map((g) => cleanSamples(g.samples).map((s) => ({ ...s, x: g.x, y: g.y })))
    .filter((g) => g.length >= 3);
  if (dots.length < 5 || (clear && dots.length < groups.length * 0.75)) return null;

  // Glare tends to hide the same part of the screen each time. Charge for the
  // dots a view never saw, so it cannot win by skipping the hard ones.
  const seen = new Set(dots.map((d) => `${d[0].x},${d[0].y}`));
  const cx = median(groups.map((g) => g.x));
  const cy = median(groups.map((g) => g.y));
  const unseen = groups
    .filter((g) => !seen.has(`${g.x},${g.y}`))
    .map((g) => Math.hypot(g.x - cx, g.y - cy));

  let best = null;
  for (const lambda of LAMBDAS) {
    const errors = dots.map((held, i) => {
      const predict = makePredictor(fitRidgeParams(dots.filter((_, j) => j !== i), lambda, use));
      const points = held.map((s) => predict(s.features));
      return Math.hypot(
        median(points.map((p) => p.x)) - held[0].x,
        median(points.map((p) => p.y)) - held[0].y,
      );
    }).concat(unseen);
    const score = errors.reduce((a, b) => a + b, 0) / errors.length;
    if (!best || score < best.score) best = { lambda, score, errorPx: median(errors) };
  }
  // Eyes that must be free of glare for this view to be trusted later. If it
  // learned from a flared eye, the tracker was inferring that eye from the other
  // one, so whichever eyes were clear during calibration have to stay clear.
  const all = groups.flatMap((g) => g.samples);
  const wasClear = (e) => all.filter((s) => s.glare?.[e]).length < all.length / 4;
  const needs = clear ? eyes : eyes.length ? [0, 1].filter(wasClear) : [];
  return { name, needs, ...best, ...fitRidgeParams(dots, best.lambda, use) };
}

function makeModel(data) {
  const views = data.views.map((view) => ({ ...view, predict: makePredictor(view) }));
  return {
    /** Null when reflections hide every eye this reader's calibration can use. */
    predict(features, glare = [false, false]) {
      const view = views.find((v) => !v.needs.some((e) => glare?.[e]));
      return view ? view.predict(features) : null;
    },
    view: views[0].name,
    errorPx: data.errorPx,
    blinkLimit: data.blinkLimit,
    data,
  };
}

/**
 * Learns features -> screen position.
 * @param groups one entry per calibration dot:
 *   { x, y, samples: [{features, blink, glare: [right, left]}] }
 * @returns { predict, view, errorPx, blinkLimit, data }. errorPx is the median
 *   miss on dots the model was not shown. Picking the best of a few views makes
 *   it slightly optimistic.
 */
export function calibrate(groups) {
  const views = Object.keys(VIEWS)
    // Learn from glare-free frames where there are enough, otherwise from all.
    .map((name) => fitView(name, groups, true) ?? fitView(name, groups, false))
    .filter(Boolean)
    .sort((a, b) => a.score - b.score);
  if (!views.length)
    throw new Error("Could not see your eyes for enough of the dots.");

  // Looking down narrows the eyes and raises the blink score, so the cut-off
  // has to sit above whatever this reader's eyes do at the bottom of the screen.
  const highest = Math.max(
    ...groups
      .filter((g) => g.samples.length >= 5)
      .map((g) => median(cleanSamples(g.samples).map((s) => s.blink ?? 0))),
  );
  const ys = groups.map((g) => g.y);
  const limit = Math.max(
    views[0].score * STAND_IN.ratio,
    (Math.max(...ys) - Math.min(...ys)) * STAND_IN.share,
  );
  return makeModel({
    version: MODEL_VERSION,
    views: views.filter((v) => v.score <= limit),
    errorPx: views[0].errorPx,
    blinkLimit: Math.min(0.95, Math.max(0.55, highest + 0.15)),
  });
}

/** Rebuilds a calibrated model from JSON saved in localStorage, or null if invalid. */
export function deserializeModel(data) {
  if (data?.version !== MODEL_VERSION || !Array.isArray(data.views) || !data.views.length) return null;
  if (![data.errorPx, data.blinkLimit].every(Number.isFinite)) return null;
  const valid = data.views.every((v) =>
    VIEWS[v?.name] && Array.isArray(v.needs) &&
    [v.use, v.mean, v.scale, v.wx, v.wy].every(
      (a) => Array.isArray(a) && a.length === VIEWS[v.name].use.length && a.every(Number.isFinite),
    ) &&
    Number.isFinite(v.mx) && Number.isFinite(v.my));
  return valid ? makeModel(data) : null;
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

/**
 * Smooths normalised gaze coordinates while suppressing blink-edge eyelid spikes
 * and single-frame tracker glitches.
 */
export class GazeFilter {
  constructor({
    minCutoff = 1.2,
    beta = 3,
    dCutoff = 1,
    blinkCooldownMs = 110,
    maxJump = 0.55,
  } = {}) {
    this.fx = new OneEuro({ minCutoff, beta, dCutoff });
    this.fy = new OneEuro({ minCutoff, beta, dCutoff });
    this.blinkCooldownMs = blinkCooldownMs;
    this.maxJump = maxJump;
    this.reset();
  }

  reset() {
    this.fx.reset();
    this.fy.reset();
    this.prevBlink = 0;
    this.lastBlinkT = -Infinity;
    this.pendingSpike = null;
  }

  /** @param sample { t, x, y, blink, blinkLimit } in normalised screen fractions (0..1) */
  next({ t, x, y, blink = 0, blinkLimit = 0.7 }) {
    const blinkRise = blink - this.prevBlink;
    this.prevBlink = blink;

    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      this.pendingSpike = null;
      return { x: null, y: null };
    }

    // Full blink or rapidly closing upper lid (which drags the tracked iris downward).
    if (blink > blinkLimit || (blink > blinkLimit * 0.65 && blinkRise > 0.12)) {
      this.lastBlinkT = t;
      this.pendingSpike = null;
      return { x: null, y: null };
    }

    // Brief cooldown while the upper lid re-opens after a blink.
    if (t - this.lastBlinkT < this.blinkCooldownMs) {
      this.pendingSpike = null;
      return { x: null, y: null };
    }

    // Require two consecutive frames before accepting an extreme teleport jump.
    if (this.fx.value !== null) {
      const jump = Math.hypot(x - this.fx.value, y - this.fy.value);
      if (jump > this.maxJump && !this.pendingSpike) {
        this.pendingSpike = { x, y, t };
        return { x: this.fx.value, y: this.fy.value };
      }
    }
    this.pendingSpike = null;
    return { x: this.fx.next(x, t), y: this.fy.next(y, t) };
  }
}
