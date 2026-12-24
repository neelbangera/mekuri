// The "look at the dots" screen. Shows a live framing preview, collects tracker
// frames for each dot (covering both screen corners and the manga page area),
// and hands them to the gaze model.
import { calibrate, cleanSamples, median } from "./gaze-model.js";

// Base anchor fractions across the full viewport. Middle goes first so eyes settle.
const BASE_DOTS = [
  [0.5, 0.5], [0.94, 0.07], [0.5, 0.07], [0.06, 0.07], [0.06, 0.5],
  [0.94, 0.5], [0.94, 0.93], [0.5, 0.93], [0.06, 0.93],
];
const FALLBACK_INTERIOR = [
  [0.72, 0.28], [0.28, 0.28], [0.72, 0.78], [0.28, 0.78],
];
const SETTLE_MS = 650;
const COLLECT_MS = 750;
const WANTED = 18;
const TIMEOUT_MS = 3200;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function dotsForPage(pageRect) {
  if (!pageRect || !pageRect.width || !pageRect.height)
    return [...BASE_DOTS, ...FALLBACK_INTERIOR];
  // Add four reading-zone dots right over the active manga page, especially the
  // bottom-left and bottom-right last-panel corners where accuracy matters most.
  const pt = (u, v) => [
    clamp((pageRect.left + pageRect.width * u) / innerWidth, 0.08, 0.92),
    clamp((pageRect.top + pageRect.height * v) / innerHeight, 0.1, 0.9),
  ];
  return [
    ...BASE_DOTS,
    pt(0.8, 0.18),
    pt(0.24, 0.45),
    pt(0.78, 0.84),
    pt(0.22, 0.84),
  ];
}

/** Which lenses had a reflection over the eye on a good share of the dots. */
function glareReport(groups) {
  const [right, left] = [0, 1].map((eye) =>
    groups.filter((g) => g.samples.filter((s) => s.glare?.[eye]).length > g.samples.length / 3).length);
  const bad = Math.ceil(groups.length / 5);
  if (right >= bad && left >= bad) return "both lenses";
  if (right >= bad) return "your right lens";
  if (left >= bad) return "your left lens";
  return null;
}

const GLARE_TIPS =
  "Tilt the screen or your glasses down a little, move any lamp off to the side, and turn on \"I wear glasses\" in Settings.";
const HEAD_TIP =
  "Still rough? Try again and turn your head slightly towards each dot, then read that way too. Reflections can't hide your head.";

export class Calibration {
  #samples = null;
  #run = 0;
  #answer = null;
  #stream = null;
  #showingPreview = false;

  constructor() {
    $("cal-cancel").addEventListener("click", () => this.cancel());
    $("cal-go").addEventListener("click", () => this.#answer?.("go"));
    $("cal-retry").addEventListener("click", () => this.#answer?.("retry"));
  }

  get open() {
    return !$("calibration").hidden;
  }

  setStream(stream) {
    this.#stream = stream ?? null;
    const preview = $("cal-preview");
    if (this.#showingPreview && this.#stream) {
      if (preview.srcObject !== this.#stream) preview.srcObject = this.#stream;
      preview.play().catch(() => {});
    } else if (!this.#stream) {
      preview.srcObject = null;
    }
  }

  /** Pass every tracker frame here. Used for live framing and dot collection. */
  feed(frame) {
    if (frame.features) this.#samples?.push(frame);
    if (!this.#showingPreview) return;
    const badge = $("cal-face-badge");
    if (!frame.face) {
      badge.textContent = "Can't see your face — look toward the camera";
      badge.dataset.state = "warn";
    } else if (frame.face.tooFar) {
      badge.textContent = "Face detected — move a little closer";
      badge.dataset.state = "warn";
    } else if (frame.face.tooClose) {
      badge.textContent = "Face detected — sit slightly further back";
      badge.dataset.state = "warn";
    } else if (!frame.face.centered) {
      badge.textContent = "Face detected — centre your face in the frame";
      badge.dataset.state = "warn";
    } else if (frame.glare?.some(Boolean)) {
      const lens = frame.glare.every(Boolean) ? "both lenses" : frame.glare[0] ? "your right lens" : "your left lens";
      badge.textContent = `Glare on ${lens} — tilt your screen or glasses`;
      badge.dataset.state = "warn";
    } else {
      badge.textContent = "Face detected · Ready";
      badge.dataset.state = "ok";
    }
  }

  #detachPreview() {
    this.#showingPreview = false;
    $("cal-preview-wrap").hidden = true;
    $("cal-preview").srcObject = null;
  }

  cancel() {
    this.#run++;
    this.#samples = null;
    this.#detachPreview();
    $("cal-progress").hidden = true;
    this.#answer?.("cancel");
    $("calibration").hidden = true;
  }

  #ask(title, text, action, { showRetry = false, showPreview = false } = {}) {
    $("calibration").hidden = false;
    $("cal-dot").hidden = true;
    $("cal-progress").hidden = true;
    document.querySelector(".cal-card").hidden = false;
    $("cal-title").textContent = title;
    $("cal-text").textContent = text;
    $("cal-go").textContent = action;
    $("cal-retry").hidden = !showRetry;
    this.#showingPreview = showPreview && Boolean(this.#stream);
    $("cal-preview-wrap").hidden = !this.#showingPreview;
    if (this.#showingPreview) {
      const preview = $("cal-preview");
      if (preview.srcObject !== this.#stream) preview.srcObject = this.#stream;
      preview.play().catch(() => {});
    } else {
      $("cal-preview").srcObject = null;
    }
    $("cal-go").focus();
    return new Promise((resolve) => {
      this.#answer = (value) => {
        this.#answer = null;
        resolve(value);
      };
    });
  }

  async #collect([fx, fy], run, label = "") {
    this.#detachPreview();
    const dot = $("cal-dot");
    const progress = $("cal-progress");
    const x = Math.round(innerWidth * fx);
    const y = Math.round(innerHeight * fy);
    document.querySelector(".cal-card").hidden = true;
    progress.textContent = label;
    progress.hidden = !label;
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
  async full(pageRect = null) {
    const run = ++this.#run;
    let choice = await this.#ask(
      "Teach it your eyes",
      "Look at each red dot until it moves. It takes about 18 seconds.\n\nSit how you normally read, with even light on your face. If you wear glasses, move until the preview stops warning about glare.",
      "Start",
      { showPreview: true },
    );
    while ((choice === "go" || choice === "retry") && run === this.#run) {
      const size = [innerWidth, innerHeight].join();
      const dots = dotsForPage(pageRect);
      const groups = [];
      for (let i = 0; i < dots.length; i++) {
        const group = await this.#collect(dots[i], run, `Dot ${i + 1} of ${dots.length}`);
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
        const glare = glareReport(groups);
        text = `It is off by about ${Math.round(model.errorPx)} pixels, or ${Math.round(miss * 100)}% of the window height.`;
        if (miss < 0.09) title = "That works well";
        else if (miss < 0.18) title = "Good enough to read with";
        else {
          title = "That came out rough";
          text += "\n\nPages may turn at the wrong time. ";
          text += glare ? "" : "Soft light from the side or sitting slightly closer usually helps. ";
          text += HEAD_TIP;
        }
        if (glare) {
          text += `\n\nThere was glare on ${glare}. `;
          if (model.view === "right" || model.view === "left")
            text += `It is following your ${model.view} eye only. `;
          text += GLARE_TIPS;
        }
      } catch (error) {
        title = "That didn't work";
        text = `${error.message} Try again with soft light on your face, and check the preview for glare if you wear glasses.`;
      }

      choice = await this.#ask(
        title,
        text,
        model ? "Start reading" : "Try again",
        { showRetry: Boolean(model), showPreview: !model },
      );
      if (choice === "go" && model) {
        this.#detachPreview();
        $("calibration").hidden = true;
        return model;
      }
    }
    this.#detachPreview();
    $("calibration").hidden = true;
    return null;
  }

  /** One dot in the middle. Resolves to the drift to add, or null. */
  async recentre(predict) {
    const run = ++this.#run;
    $("calibration").hidden = false;
    const group = await this.#collect([0.5, 0.5], run, "Look at the dot to re-centre");
    if (!group) return null;
    $("cal-progress").hidden = true;
    $("calibration").hidden = true;
    if (group.samples.length < 5) return null;
    const cleaned = cleanSamples(group.samples);
    const points = cleaned.map((s) => predict(s.features, s.glare)).filter(Boolean);
    if (points.length < 3) return null;
    return {
      x: group.x - median(points.map((p) => p.x)),
      y: group.y - median(points.map((p) => p.y)),
    };
  }
}
