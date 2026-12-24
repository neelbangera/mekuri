// Turns pages from a head tilt. A tilt is large, deliberate and visible through
// glasses, glare and bad light, so unlike gaze it needs no calibration.

const TILT = 11; // degrees away from how the reader normally holds their head
const RELEASE = 6; // back within this before another tilt counts
const HOLD_MS = 250;
const LEARN_MS = 800; // finding the reader's normal angle
const REBASE_MS = 3000; // a tilt held this long is a new posture, not a request

export class TiltDetector {
  constructor() {
    this.reset();
  }

  reset() {
    this.rest = null;
    this.startT = null;
    this.lastT = null;
    this.side = 0;
    this.heldMs = 0;
    this.fired = false;
  }

  /**
   * @param tilt degrees, positive towards the reader's left shoulder, or null
   * @returns { turn, side, progress }, turn is -1 (left), 1 (right) or 0
   */
  update({ t, tilt }) {
    const idle = { turn: 0, side: 0, progress: 0 };
    const dt = this.lastT === null ? 0 : Math.min(100, t - this.lastT);
    this.lastT = t;
    if (tilt === null) {
      this.heldMs = 0;
      return idle;
    }
    this.startT ??= t;
    this.rest ??= tilt;
    const learning = t - this.startT < LEARN_MS;
    const away = tilt - this.rest;
    if (learning || Math.abs(away) < RELEASE) {
      // Follow slow changes in posture.
      this.rest += away * (1 - Math.exp(-dt / (learning ? 200 : 4000)));
      this.fired = false;
      this.side = 0;
      this.heldMs = 0;
      return idle;
    }
    const side = away > 0 ? -1 : 1;
    if (side !== this.side) {
      this.side = side;
      this.heldMs = 0;
    }
    if (Math.abs(away) < TILT && !this.fired) {
      this.heldMs = 0;
      return idle;
    }
    this.heldMs += dt;
    if (this.heldMs > REBASE_MS) {
      this.rest = tilt;
      this.fired = false;
      this.heldMs = 0;
      return idle;
    }
    if (this.fired) return idle;
    if (this.heldMs < HOLD_MS) return { turn: 0, side, progress: this.heldMs / HOLD_MS };
    this.fired = true;
    return { turn: side, side, progress: 1 };
  }
}
