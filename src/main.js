import { Calibration } from "./calibration.js";
import { demoPages } from "./demo.js";
import { OneEuro } from "./gaze-model.js";
import { readFiles } from "./library.js";
import { Tracker } from "./tracker.js";
import { DEFAULTS, TurnDetector } from "./turn-detector.js";

const $ = (id) => document.getElementById(id);
const MAX_PATIENCE = 3;
// Going back this soon after an automatic turn means it turned too early.
const REGRET_MS = 4000;

// ---- settings ---------------------------------------------------------

const settings = { rtl: DEFAULTS.rtl, patience: DEFAULTS.patience, showGaze: false };
try {
  const saved = JSON.parse(localStorage.getItem("mekuri") ?? "{}");
  for (const key of Object.keys(settings))
    if (typeof saved[key] === typeof settings[key]) settings[key] = saved[key];
} catch {
  // Storage is blocked or corrupt. Defaults are fine.
}

const detector = new TurnDetector(settings);

function changeSettings(changes) {
  Object.assign(settings, changes);
  detector.configure({ rtl: settings.rtl, patience: settings.patience });
  try {
    localStorage.setItem("mekuri", JSON.stringify(settings));
  } catch {
    // Not saved. Still applies until the tab closes.
  }
}

// ---- pages ------------------------------------------------------------

let pages = [];
let index = 0;
let pageRect = null;
let lastAutoTurn = -Infinity;
let source = "off"; // "off" | "eyes" | "mouse"
let paused = false;

let toastTimer;
function toast(message, ms = 3200) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), ms);
}

// Remembers the page you were on in each book.
const PLACES = "mekuri-places";
let bookKey = null;
function readPlaces() {
  try {
    return JSON.parse(localStorage.getItem(PLACES)) ?? {};
  } catch {
    return {};
  }
}
function savePlace() {
  if (!bookKey) return;
  try {
    localStorage.setItem(PLACES, JSON.stringify({ ...readPlaces(), [bookKey]: index }));
  } catch {
    // Not saved. The book just opens at the start next time.
  }
}

// Folders inside a book are its chapters.
let chapters = [];
function listChapters() {
  chapters = [];
  pages.forEach((page, start) => {
    const name = page.name.split("/").slice(0, -1).pop() ?? "";
    if (chapters.at(-1)?.name !== name) chapters.push({ name, start });
  });
  $("chapters").replaceChildren(...chapters.map(({ name, start }) => new Option(name || "Pages", start)));
  $("chapters").hidden = chapters.length < 2;
}

function openBook(newPages, key = null) {
  if (!newPages.length) {
    toast("No pages found. Open a CBZ, a ZIP, or some images.");
    return;
  }
  closeBook();
  pages = newPages.map((page) => ({ ...page, url: page.url ?? URL.createObjectURL(page.blob) }));
  $("home").hidden = true;
  $("reader").hidden = false;
  listChapters();
  bookKey = key;
  const place = readPlaces()[key];
  showPage(Number.isInteger(place) && place >= 0 && place < pages.length ? place : 0);
}

function closeBook() {
  setSource("off");
  pages.forEach((page) => URL.revokeObjectURL(page.url));
  pages = [];
  $("reader").hidden = true;
  $("home").hidden = false;
}

async function showPage(next, direction = 0) {
  index = next;
  pageRect = null; // no gaze is counted until the new page is on screen
  setRing("reading", 0);
  const img = $("page");
  img.src = pages[index].url;
  img.alt = `Page ${index + 1}`;
  $("counter").textContent = `${index + 1} / ${pages.length}`;
  if (chapters.length) $("chapters").value = chapters.findLast(({ start }) => start <= index).start;
  savePlace();
  try {
    await img.decode();
  } catch {
    if (index === next && pages.length) toast(`Page ${next + 1} could not be shown.`);
    return;
  }
  if (index !== next || !pages.length) return;
  measurePage();
  detector.startPage({ spread: img.naturalWidth > img.naturalHeight * 1.1 });
  if (direction && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const from = direction * (settings.rtl ? -1 : 1) * 28;
    img.animate(
      [{ transform: `translateX(${from}px)`, opacity: 0.2 }, { transform: "none", opacity: 1 }],
      { duration: 160, easing: "ease-out" },
    );
  }
  if (pages[index + 1]) new Image().src = pages[index + 1].url;
}

function measurePage() {
  const img = $("page");
  if (!pages.length || !img.naturalWidth) return;
  // offset sizes ignore the turn animation, unlike getBoundingClientRect.
  const stage = $("stage").getBoundingClientRect();
  const width = img.offsetWidth;
  const height = img.offsetHeight;
  pageRect = {
    left: stage.left + (stage.width - width) / 2,
    top: stage.top + (stage.height - height) / 2,
    width,
    height,
  };
  const ring = $("ring");
  const outside = pageRect.left > 60;
  const inset = outside ? -54 : 10;
  const left = settings.rtl
    ? pageRect.left + inset
    : pageRect.left + width - inset - 44;
  ring.style.left = `${left}px`;
  ring.style.top = `${pageRect.top + height - 54}px`;
}

function turn(step, automatic = false) {
  if (!pages.length) return;
  const now = performance.now();
  const next = index + step;
  if (next < 0) return;
  if (next >= pages.length) {
    toast("That was the last page.");
    return;
  }
  if (step < 0 && now - lastAutoTurn < REGRET_MS && settings.patience < MAX_PATIENCE) {
    changeSettings({ patience: Math.min(MAX_PATIENCE, Math.round(settings.patience * 11.5) / 10) });
    toast("Sorry, too soon. It will wait a little longer from now on.");
  }
  lastAutoTurn = automatic ? now : -Infinity;
  showPage(next, step);
}

function setRing(phase, progress) {
  const ring = $("ring");
  ring.classList.toggle("waiting", phase === "waiting");
  ring.classList.toggle("turning", phase === "turning");
  ring.querySelector(".fill").style.strokeDashoffset = 100 - progress * 100;
}

// ---- gaze -------------------------------------------------------------

/** One gaze point in window pixels, or null x and y when the eyes are shut. */
function onGaze({ t, x, y }) {
  const seen = x !== null;
  const dot = $("gaze-dot");
  dot.hidden = !(settings.showGaze && seen && source !== "off");
  if (seen) dot.style.transform = `translate(${x}px, ${y}px)`;

  if (paused || !pageRect || $("settings").open || calibration.open) return;
  const result = detector.update({
    t,
    u: seen ? (x - pageRect.left) / pageRect.width : null,
    v: seen ? (y - pageRect.top) / pageRect.height : null,
  });
  setRing(result.phase, result.turn ? 0 : result.progress);
  if (result.turn) turn(1, true);
}

const calibration = new Calibration();
const filters = { x: new OneEuro(), y: new OneEuro() };
let model = null;
let drift = { x: 0, y: 0 };
let faceSeenAt = 0;

const tracker = new Tracker($("camera"), {
  onFrame(frame) {
    calibration.feed(frame);
    if (source !== "eyes" || !model) return;
    if (frame.features) faceSeenAt = frame.t;
    if (!paused)
      setStatus(frame.t - faceSeenAt > 1500 ? "Can't see your face" : "Following your eyes");
    if (!frame.features || frame.blink > model.blinkLimit) {
      onGaze({ t: frame.t, x: null, y: null });
      return;
    }
    const raw = model.predict(frame.features);
    // Filtered as fractions of the window so it behaves the same on any screen.
    onGaze({
      t: frame.t,
      x: filters.x.next((raw.x + drift.x) / innerWidth, frame.t) * innerWidth,
      y: filters.y.next((raw.y + drift.y) / innerHeight, frame.t) * innerHeight,
    });
  },
  onLost() {
    setSource("off");
    toast("The camera was disconnected.");
  },
});

function setStatus(text) {
  if ($("status").textContent !== text) $("status").textContent = text;
}

function setSource(next) {
  if (source === "eyes" || next !== "eyes") {
    tracker.stop();
    calibration.cancel();
    model = null;
  }
  source = next;
  paused = false;
  detector.startPage({ spread: $("page").naturalWidth > $("page").naturalHeight * 1.1 });
  setRing("reading", 0);
  $("gaze-dot").hidden = true;
  $("recentre").hidden = next !== "eyes";
  $("toggle-eyes").textContent = next === "eyes" ? "Stop using my eyes" : "Use my eyes";
  $("toggle-mouse").setAttribute("aria-pressed", String(next === "mouse"));
  setStatus({ off: "Eyes off", eyes: "Starting the camera", mouse: "Following your mouse" }[next]);
  if (next === "mouse") followMouse();
}

async function useEyes() {
  setSource("eyes");
  try {
    await tracker.start();
  } catch (error) {
    if (source !== "eyes") return;
    console.warn(error);
    setSource("off");
    toast(error.message, 6000);
    return;
  }
  if (source === "eyes") await recalibrate();
}

async function recalibrate() {
  model = null;
  const result = await calibration.full();
  if (source !== "eyes") return;
  if (!result) {
    setSource("off");
    return;
  }
  model = result;
  drift = { x: 0, y: 0 };
  beginReading();
}

async function recentre() {
  if (source !== "eyes" || !model || calibration.open) return;
  const result = await calibration.recentre(model.predict);
  if (source !== "eyes" || !model) return;
  if (result) drift = result;
  else toast("Could not re-centre. The old setting is still in use.");
  beginReading();
}

function beginReading() {
  faceSeenAt = performance.now();
  filters.x.reset();
  filters.y.reset();
  detector.startPage({ spread: $("page").naturalWidth > $("page").naturalHeight * 1.1 });
}

const mouse = { x: null, y: null };
addEventListener("pointermove", (event) => {
  mouse.x = event.clientX;
  mouse.y = event.clientY;
});

function followMouse() {
  if (source !== "mouse") return;
  onGaze({ t: performance.now(), ...mouse });
  requestAnimationFrame(followMouse);
}

function togglePause() {
  if (source === "off") return;
  paused = !paused;
  setRing("reading", 0);
  setStatus(paused ? "Paused" : source === "mouse" ? "Following your mouse" : "Following your eyes");
  if (!paused) beginReading();
}

// ---- controls ---------------------------------------------------------

async function openFiles(files) {
  if (!files.length) return;
  toast("Opening…", 60000);
  try {
    const found = await readFiles(files);
    $("toast").classList.remove("show");
    openBook(found, found.length ? `${found[0].name}, ${found.length} pages` : null);
  } catch (error) {
    toast(error.message, 6000);
  }
}

for (const [button, input] of [["pick-files", "file-input"], ["pick-folder", "folder-input"]]) {
  $(button).addEventListener("click", () => $(input).click());
  $(input).addEventListener("change", (event) => {
    openFiles([...event.target.files]);
    event.target.value = "";
  });
}
$("open-demo").addEventListener("click", () => openBook(demoPages()));
$("close-book").addEventListener("click", closeBook);
$("chapters").addEventListener("change", (event) => {
  event.target.blur(); // give the arrow keys back to page turning
  lastAutoTurn = -Infinity;
  showPage(Number(event.target.value));
});
$("toggle-eyes").addEventListener("click", () => (source === "eyes" ? setSource("off") : useEyes()));
$("toggle-mouse").addEventListener("click", () => setSource(source === "mouse" ? "off" : "mouse"));
$("recentre").addEventListener("click", recentre);

let dragDepth = 0;
const setDragging = (depth) => {
  dragDepth = Math.max(0, depth);
  document.body.classList.toggle("dragging", dragDepth > 0);
};
addEventListener("dragenter", () => setDragging(dragDepth + 1));
addEventListener("dragleave", () => setDragging(dragDepth - 1));
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  setDragging(0);
  openFiles([...event.dataTransfer.files]);
});

$("stage").addEventListener("click", (event) => {
  const leftHalf = event.clientX < innerWidth / 2;
  turn(leftHalf === settings.rtl ? 1 : -1);
});

addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (calibration.open) {
    if (event.key === "Escape") calibration.cancel();
    return;
  }
  if (!pages.length || $("settings").open) return;
  const actions = {
    ArrowLeft: () => turn(settings.rtl ? 1 : -1),
    ArrowRight: () => turn(settings.rtl ? -1 : 1),
    " ": () => turn(1),
    p: togglePause,
    c: recentre,
    f: () =>
      document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen?.().catch(() => {}),
  };
  const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  // Space on a focused button should press the button.
  if (!action || (event.key === " " && event.target.closest?.("button"))) return;
  event.preventDefault();
  action();
});

let resizeTimer;
addEventListener("resize", () => {
  measurePage();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (source !== "eyes" || !model || calibration.open) return;
    toast("The window changed size, so your eyes need setting up again.", 5000);
    recalibrate();
  }, 600);
});

$("open-settings").addEventListener("click", () => {
  document.querySelector(`[name=direction][value=${settings.rtl ? "rtl" : "ltr"}]`).checked = true;
  $("patience").value = settings.patience;
  $("patience-value").textContent = `${settings.patience.toFixed(1)}×`;
  $("show-gaze").checked = settings.showGaze;
  $("settings").showModal();
});
$("settings").addEventListener("input", () => {
  changeSettings({
    rtl: document.querySelector("[name=direction]:checked").value === "rtl",
    patience: Number($("patience").value),
    showGaze: $("show-gaze").checked,
  });
  $("patience-value").textContent = `${settings.patience.toFixed(1)}×`;
  measurePage();
});
$("settings").addEventListener("close", beginReading);

addEventListener("pointermove", (event) => {
  if ($("home").hidden) return;
  const box = $("mascot").getBoundingClientRect();
  const dx = event.clientX - (box.left + box.width / 2);
  const dy = event.clientY - (box.top + box.height / 2);
  const reach = Math.min(1, Math.hypot(dx, dy) / box.width) * 70;
  const angle = Math.atan2(dy, dx);
  $("mascot-iris").setAttribute(
    "transform",
    `translate(${Math.cos(angle) * reach} ${Math.sin(angle) * reach})`,
  );
});

// `npm start -- <folder>` hands the app a book to open. A plain web host has none.
const response = await fetch("book.json").catch(() => null);
const book = response?.ok ? await response.json().catch(() => null) : null;
if (book && !pages.length)
  openBook(book.pages.map((name, i) => ({ name, url: `book/${i}` })), book.name);
