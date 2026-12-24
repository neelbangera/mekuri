// Decides when a reader has finished a page.
//
// Input is a stream of gaze points in page coordinates: u runs left to right
// and v top to bottom, both 0..1 on the page. Webcam gaze is only good to a
// couple of centimetres, so nothing here tries to follow individual panels.
// It asks three coarse questions instead:
//
//   1. Did the eyes travel down the page? (checkpoints)
//   2. Are they now resting where the last panel is? (end zone)
//   3. Have they rested there long enough, given how fast this page was read?
//
// No DOM and no clock in here: every sample carries its own timestamp.

export const DEFAULTS = {
  rtl: true,
  // Multiplies the wait in the last panel. Higher is more patient.
  patience: 1.4,
  // Shortest wait in the end zone, before pace is added.
  baseDwellMs: 700,
  // The visible "about to turn" part at the end of the wait.
  graceMs: 500,
  // How much of the expected last-panel reading time to add to the wait.
  paceWeight: 1,
  maxDwellMs: 5000,
  // Never turn a page that has been looked at for less than this.
  minPageMs: 2000,
  // Gaze time needed inside a checkpoint for it to count.
  checkpointMs: 180,
  // If the checkpoints were never met (splash page, poor calibration), stop
  // requiring them after this much time on the page.
  fallbackMs: 9000,
  // Leaving the end zone for less than this changes nothing.
  exitToleranceMs: 250,
  // Losing the eyes for less than this is treated as a blink.
  blinkToleranceMs: 700,
};

const MAX_STEP_MS = 100;
// Gaze this far outside the page still counts as looking at it.
const PAGE_MARGIN = 0.3;
// The end zone grows by this much once entered, so its edge does not flicker.
const HYSTERESIS = 0.08;

// This far from the end zone is a deliberate look elsewhere, not noise.
const AWAY = { u: 0.35, v: 0.2 };

// Zones are written for right-to-left pages and mirrored for left-to-right.
const SINGLE = {
  checkpoints: [
    ({ v }) => v < 0.45,
    ({ v }) => v > 0.25 && v < 0.75,
  ],
  end: { u: 0.5, v: 0.62 },
};
const SPREAD = {
  checkpoints: [
    ({ u, v }) => u > 0.45 && v < 0.5,
    ({ u, v }) => u > 0.45 && v > 0.5,
    ({ u, v }) => u < 0.55 && v < 0.5,
  ],
  end: { u: 0.28, v: 0.62 },
};

export class TurnDetector {
  constructor(settings = {}) {
    this.settings = { ...DEFAULTS, ...settings };
    this.startPage();
  }

  configure(settings) {
    Object.assign(this.settings, settings);
  }

  /** Call whenever a new page is shown. Wide images are treated as spreads. */
  startPage({ spread = false } = {}) {
    this.layout = spread ? SPREAD : SINGLE;
    this.lastT = null;
    this.onPageMs = 0;
    this.elsewhereMs = 0;
    this.checkpoint = 0;
    this.checkpointHeldMs = 0;
    this.done = false;
    this.#clearDwell();
  }

  #clearDwell() {
    this.dwellMs = 0;
    this.outMs = 0;
    this.lostMs = 0;
  }

  /** Time the eyes must rest in the end zone before this page turns. */
  get requiredMs() {
    const s = this.settings;
    const { u, v } = this.layout.end;
    const endArea = u * (1 - v);
    // If the rest of the page took this long, the last panel should take
    // about its share of the area.
    const expected = this.elsewhereMs * (endArea / (1 - endArea));
    const wait = (s.baseDwellMs + s.paceWeight * expected) * s.patience;
    return Math.min(s.maxDwellMs, Math.max(s.graceMs, wait));
  }

  get armed() {
    const s = this.settings;
    if (this.onPageMs < s.minPageMs) return false;
    return (
      this.checkpoint >= this.layout.checkpoints.length ||
      this.onPageMs >= s.fallbackMs
    );
  }

  #inEnd(point) {
    const { u, v } = this.layout.end;
    const slack = this.dwellMs > 0 ? HYSTERESIS : 0;
    return point.u < u + slack && point.v > v - slack;
  }

  #farFromEnd(point) {
    const { u, v } = this.layout.end;
    return point.v < v - AWAY.v || point.u > u + AWAY.u;
  }

  /**
   * Feed one sample. Pass u and v as null while the eyes are closed or lost.
   * Returns { turn, phase, progress }, where phase is one of
   * "reading" | "ready" | "waiting" | "turning" | "done".
   */
  update({ t, u, v }) {
    const s = this.settings;
    const dt =
      this.lastT === null
        ? 0
        : Math.min(MAX_STEP_MS, Math.max(0, t - this.lastT));
    this.lastT = t;
    if (this.done) return this.#report("done", 1);

    const lost = !Number.isFinite(u) || !Number.isFinite(v);
    if (lost) {
      this.lostMs += dt;
      if (this.lostMs > s.blinkToleranceMs) this.dwellMs = 0;
      return this.#report();
    }
    this.lostMs = 0;

    const point = { u: s.rtl ? u : 1 - u, v };
    const onPage =
      point.u > -PAGE_MARGIN &&
      point.u < 1 + PAGE_MARGIN &&
      point.v > -PAGE_MARGIN &&
      point.v < 1 + PAGE_MARGIN;

    if (onPage) this.onPageMs += dt;
    const inEnd = onPage && this.#inEnd(point);
    if (onPage && !inEnd) this.elsewhereMs += dt;

    const nextCheckpoint = this.layout.checkpoints[this.checkpoint];
    if (onPage && nextCheckpoint?.(point)) {
      this.checkpointHeldMs += dt;
      if (this.checkpointHeldMs >= s.checkpointMs) {
        this.checkpoint += 1;
        this.checkpointHeldMs = 0;
      }
    }

    if (inEnd && this.armed) {
      this.dwellMs += dt;
      this.outMs = 0;
    } else if (this.dwellMs > 0) {
      // Wobbling over the edge drains the wait. Clearly looking away cancels it.
      this.outMs += dt;
      if (this.outMs > s.exitToleranceMs) {
        if (!onPage || this.#farFromEnd(point)) this.#clearDwell();
        else this.dwellMs = Math.max(0, this.dwellMs - dt);
      }
    }

    if (this.dwellMs > 0 && this.dwellMs >= this.requiredMs) {
      this.done = true;
      return { ...this.#report("done", 1), turn: true };
    }
    return this.#report();
  }

  #report(phase, progress) {
    if (!phase) {
      const required = this.requiredMs;
      progress = Math.min(1, this.dwellMs / required);
      if (this.dwellMs === 0) phase = this.armed ? "ready" : "reading";
      else if (this.dwellMs >= required - this.settings.graceMs)
        phase = "turning";
      else phase = "waiting";
    }
    return { turn: false, phase, progress };
  }
}
