// The "look at the dots" screen. Collects tracker frames for each dot and
// hands them to the gaze model.
import { calibrate, median } from "./gaze-model.js";

// Fractions of the window. The middle goes first so the eyes start settled.
const DOTS = [
  [0.5, 0.5], [0.95, 0.06], [0.5, 0.06], [0.05, 0.06], [0.05, 0.5],
  [0.95, 0.5], [0.95, 0.94], [0.5, 0.94], [0.05, 0.94],
  [0.28, 0.72], [0.72, 0.28],
];
const SETTLE_MS = 800;
const COLLECT_MS = 900;
const WANTED = 20;
const TIMEOUT_MS = 3500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const $ = (id) => document.getElementById(id);

export class Calibration {
  #samples = null;
  #run = 0;
  #answer = null;

  constructor() {
    $("cal-cancel").addEventListener("click", () => this.cancel());
    $("cal-go").addEventListener("click", () => this.#answer?.(true));
  }

  get open() {
    return !$("calibration").hidden;
  }

  /** Pass every tracker frame here. It is ignored unless a dot is showing. */
  feed(frame) {
    if (frame.features) this.#samples?.push(frame);
  }

  cancel() {
    this.#run++;
    this.#samples = null;
    this.#answer?.(false);
    $("calibration").hidden = true;
  }

  #ask(title, text, action) {
    $("calibration").hidden = false;
    $("cal-dot").hidden = true;
    document.querySelector(".cal-card").hidden = false;
    $("cal-title").textContent = title;
    $("cal-text").textContent = text;
    $("cal-go").textContent = action;
    $("cal-go").focus();
    return new Promise((resolve) => {
      this.#answer = (value) => {
        this.#answer = null;
        resolve(value);
      };
    });
  }

  async #collect([fx, fy], run) {
    const dot = $("cal-dot");
    const x = Math.round(innerWidth * fx);
    const y = Math.round(innerHeight * fy);
    document.querySelector(".cal-card").hidden = true;
    dot.hidden = false;
    dot.style.left = `${x}px`;
    dot.style.top = `${y}px`;
    dot.classList.add("arriving");
    dot.getBoundingClientRect(); // restart the shrink
    dot.classList.remove("arriving");
    await sleep(SETTLE_MS);
    if (run !== this.#run) return null;

    const samples = (this.#samples = []);
    const started = performance.now();
    let elapsed = 0;
    while (elapsed < COLLECT_MS || (samples.length < WANTED && elapsed < TIMEOUT_MS)) {
      await sleep(50);
      if (run !== this.#run) return null;
      elapsed = performance.now() - started;
    }
    this.#samples = null;
    return { x, y, samples };
  }

  /** Full calibration. Resolves to a model, or null if cancelled. */
  async full() {
    const run = ++this.#run;
    let go = await this.#ask(
      "Teach it your eyes",
      "Look at each red dot until it moves. It takes about 20 seconds.\n\nSit how you normally read, with light on your face, and keep your head still.",
      "Start",
    );
    while (go && run === this.#run) {
      const size = [innerWidth, innerHeight].join();
      const groups = [];
      for (const dot of DOTS) {
        const group = await this.#collect(dot, run);
        if (!group) return null;
        groups.push(group);
      }

      let model = null;
      let title;
      let text;
      try {
        if (size !== [innerWidth, innerHeight].join())
          throw new Error("The window changed size part way through.");
        model = calibrate(groups);
        const miss = model.errorPx / innerHeight;
        text = `It is off by about ${Math.round(model.errorPx)} pixels, or ${Math.round(miss * 100)}% of the window height.`;
        if (miss < 0.1) title = "That works well";
        else if (miss < 0.2) title = "Good enough to read with";
        else {
          title = "That came out rough";
          text += "\n\nPages may turn at the wrong time. More light on your face usually helps.";
        }
      } catch (error) {
        title = "That didn't work";
        text = `${error.message} Try again with more light on your face.`;
      }

      go = await this.#ask(title, text, model ? "Start reading" : "Try again");
      if (go && model) {
        $("calibration").hidden = true;
        return model;
      }
    }
    return null;
  }

  /** One dot in the middle. Resolves to the drift to add, or null. */
  async recentre(predict) {
    const run = ++this.#run;
    $("calibration").hidden = false;
    const group = await this.#collect([0.5, 0.5], run);
    if (!group) return null;
    $("calibration").hidden = true;
    if (group.samples.length < 5) return null;
    const points = group.samples.map((s) => predict(s.features));
    return {
      x: group.x - median(points.map((p) => p.x)),
      y: group.y - median(points.map((p) => p.y)),
    };
  }
}
