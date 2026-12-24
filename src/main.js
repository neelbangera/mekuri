import { Calibration } from "./calibration.js";
import { demoPages } from "./demo.js";
import { GazeFilter, deserializeModel } from "./gaze-model.js";
import { readFiles } from "./library.js";
import { DEFAULT_HOLD_MS, TiltDetector } from "./tilt.js";
import { Tracker } from "./tracker.js";
import { DEFAULTS, TurnDetector, dwellFor } from "./turn-detector.js";

const $ = (id) => document.getElementById(id);
const MAX_PATIENCE = 3;
// Going back this soon after an automatic turn means it turned too early.
const REGRET_MS = 4000;
const CAL_STORAGE = "mekuri-cal";
const SIZE_TOLERANCE_PX = 24;

// ---- settings ---------------------------------------------------------

const settings = {
  rtl: DEFAULTS.rtl,
  patience: DEFAULTS.patience,
  tiltHoldMs: DEFAULT_HOLD_MS,
  showGaze: false,
  glasses: false,
  doublePage: false,
  coverOffset: true,
};
try {
  const saved = JSON.parse(localStorage.getItem("mekuri") ?? "{}");
  for (const key of Object.keys(settings))
    if (typeof saved[key] === typeof settings[key]) settings[key] = saved[key];
} catch {
  // Storage is blocked or corrupt. Defaults are fine.
}

const detector = new TurnDetector(settings);
const tiltDetector = new TiltDetector({ holdMs: settings.tiltHoldMs });

function syncLayoutUI() {
  $("spread").classList.toggle("rtl", settings.rtl);
  $("spread").classList.toggle("dim", settings.glasses);
  const btn = $("toggle-layout");
  btn.textContent = settings.doublePage ? "Spread" : "Single";
  btn.setAttribute("aria-pressed", String(settings.doublePage));
}

function changeSettings(changes) {
  const layoutChanged =
    ("doublePage" in changes && changes.doublePage !== settings.doublePage) ||
    ("coverOffset" in changes && changes.coverOffset !== settings.coverOffset) ||
    ("rtl" in changes && changes.rtl !== settings.rtl);
  Object.assign(settings, changes);
  detector.configure({ rtl: settings.rtl, patience: settings.patience });
  tiltDetector.holdMs = settings.tiltHoldMs;
  syncLayoutUI();
  try {
    localStorage.setItem("mekuri", JSON.stringify(settings));
  } catch {
    // Not saved. Still applies until the tab closes.
  }
  if (layoutChanged && pages.length) showPage(index);
  else measurePage();
}

// ---- saved calibration ------------------------------------------------

function loadSavedModel() {
  try {
    const raw = JSON.parse(localStorage.getItem(CAL_STORAGE));
    if (!raw) return null;
    if (
      Math.abs(raw.width - innerWidth) > SIZE_TOLERANCE_PX ||
      Math.abs(raw.height - innerHeight) > SIZE_TOLERANCE_PX
    )
      return null;
    return deserializeModel(raw.model);
  } catch {
    return null;
  }
}

function saveModel(calibrated) {
  if (!calibrated?.data) return;
  try {
    localStorage.setItem(
      CAL_STORAGE,
      JSON.stringify({ width: innerWidth, height: innerHeight, savedAt: Date.now(), model: calibrated.data }),
    );
  } catch {
    // Storage unavailable; calibration still works for this session.
  }
}

// ---- pages ------------------------------------------------------------

let pages = [];
let index = 0;
let visibleCount = 1;
let pageRect = null;
let lastAutoTurn = -Infinity;
let source = "off"; // "off" | "eyes" | "head" | "mouse"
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
function chapterNameOf(page) {
  return page.name.split("/").slice(0, -1).pop() ?? "";
}
function listChapters() {
  chapters = [];
  pages.forEach((page, start) => {
    const name = chapterNameOf(page);
    if (chapters.at(-1)?.name !== name) chapters.push({ name, start });
  });
  $("chapters").replaceChildren(...chapters.map(({ name, start }) => new Option(name || "Pages", start)));
  $("chapters").hidden = chapters.length < 2;
}

const isWide = (img) => img.naturalWidth > img.naturalHeight * 1.1;

function canAttemptPair(i) {
  if (!settings.doublePage) return false;
  if (i + 1 >= pages.length) return false;
  if (settings.coverOffset && i === 0) return false;
  // Never stitch the last page of one chapter to the cover of the next.
  if (chapterNameOf(pages[i]) !== chapterNameOf(pages[i + 1])) return false;
  return true;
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
  $("scrubber").max = String(pages.length);
  syncLayoutUI();
  listChapters();
  bookKey = key;
  const place = readPlaces()[key];
  showPage(Number.isInteger(place) && place >= 0 && place < pages.length ? place : 0);
}

function closeBook() {
  setSource("off");
  pages.forEach((page) => URL.revokeObjectURL(page.url));
  pages = [];
  visibleCount = 1;
  $("reader").hidden = true;
  $("home").hidden = false;
}

function updateCounter() {
  $("counter").textContent =
    visibleCount === 2
      ? `${index + 1}–${index + 2} / ${pages.length}`
      : `${index + 1} / ${pages.length}`;
  $("scrubber").value = String(index + 1);
  if (chapters.length)
    $("chapters").value = chapters.findLast(({ start }) => start <= index).start;
}

function preloadAround(start) {
  for (const offset of [1, 2, 3, -1]) {
    const p = pages[start + offset];
    if (p) new Image().src = p.url;
  }
}

async function showPage(next, direction = 0) {
  index = next;
  visibleCount = 1;
  pageRect = null; // no gaze is counted until the new page is on screen
  setRing("reading", 0);
  setEndZone("reading");

  const spreadEl = $("spread");
  const img = $("page");
  const imgNext = $("page-next");
  imgNext.hidden = true;
  spreadEl.classList.remove("paired");

  img.src = pages[index].url;
  img.alt = `Page ${index + 1}`;
  updateCounter();
  savePlace();

  try {
    await img.decode();
  } catch {
    if (index === next && pages.length) toast(`Page ${next + 1} could not be shown.`);
    return;
  }
  if (index !== next || !pages.length) return;

  let paired = false;
  if (canAttemptPair(index) && !isWide(img)) {
    imgNext.src = pages[index + 1].url;
    imgNext.alt = `Page ${index + 2}`;
    try {
      await imgNext.decode();
      if (index !== next || !pages.length) return;
      if (!isWide(imgNext)) {
        paired = true;
        visibleCount = 2;
        imgNext.hidden = false;
        spreadEl.classList.add("paired");
        updateCounter();
      }
    } catch {
      // Second image failed to decode; fall back to single page.
    }
  }

  detector.startPage({ spread: paired || isWide(img) });
  measurePage();
  if (direction && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const from = direction * (settings.rtl ? -1 : 1) * 28;
    spreadEl.animate(
      [{ transform: `translateX(${from}px)`, opacity: 0.2 }, { transform: "none", opacity: 1 }],
      { duration: 160, easing: "ease-out" },
    );
  }
  preloadAround(index + visibleCount - 1);
}

function measurePage() {
  const img = $("page");
  const imgNext = $("page-next");
  if (!pages.length || !img.naturalWidth) return;
  const stage = $("stage").getBoundingClientRect();
  const paired = !imgNext.hidden && imgNext.offsetWidth > 0;
  const width = paired ? img.offsetWidth + imgNext.offsetWidth : img.offsetWidth;
  const height = paired ? Math.max(img.offsetHeight, imgNext.offsetHeight) : img.offsetHeight;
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

  const zone = detector.endZone;
  const zoneEl = $("end-zone");
  zoneEl.style.left = `${pageRect.left + zone.left * pageRect.width}px`;
  zoneEl.style.top = `${pageRect.top + zone.top * pageRect.height}px`;
  zoneEl.style.width = `${(zone.right - zone.left) * pageRect.width}px`;
  zoneEl.style.height = `${(zone.bottom - zone.top) * pageRect.height}px`;
}

function turn(step, automatic = false) {
  if (!pages.length) return;
  const now = performance.now();
  let next;
  if (step > 0) {
    next = index + visibleCount;
  } else {
    const back = settings.doublePage && index >= 2 && !(settings.coverOffset && index === 1) ? 2 : 1;
    next = Math.max(0, index - back);
    if (next === index) return;
  }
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

function setEndZone(phase) {
  const zoneEl = $("end-zone");
  const visible = settings.showGaze && source !== "off" && !paused && Boolean(pageRect);
  zoneEl.hidden = !visible;
  if (!visible) return;
  zoneEl.classList.toggle("armed", phase === "ready");
  zoneEl.classList.toggle("waiting", phase === "waiting");
  zoneEl.classList.toggle("turning", phase === "turning");
}

// ---- gaze -------------------------------------------------------------

/** One gaze point in window pixels, or null x and y when the eyes are shut. */
function onGaze({ t, x, y }) {
  const seen = x !== null;
  const dot = $("gaze-dot");
  dot.hidden = !(settings.showGaze && seen && source !== "off");
  if (seen) dot.style.transform = `translate(${x}px, ${y}px)`;

  if (paused || !pageRect || $("settings").open || calibration.open) {
    setEndZone("reading");
    return;
  }
  const result = detector.update({
    t,
    u: seen ? (x - pageRect.left) / pageRect.width : null,
    v: seen ? (y - pageRect.top) / pageRect.height : null,
  });
  setRing(result.phase, result.turn ? 0 : result.progress);
  setEndZone(result.phase);
  if (result.turn) turn(1, true);
}

const calibration = new Calibration();
const gazeFilter = new GazeFilter();
let model = null;
let drift = { x: 0, y: 0 };
let faceSeenAt = 0;
let eyesReadAt = 0;

/** Tilting left turns towards the left, as if pushing the page that way. */
function onTilt({ t, tilt }) {
  if (tilt !== null) faceSeenAt = t;
  if (paused || $("settings").open) return;
  setStatus(t - faceSeenAt > 1500 ? "Can't see your face" : "Tilt your head to turn");
  const { turn: side, progress } = tiltDetector.update({ t, tilt });
  setRing(progress ? "turning" : "reading", side ? 0 : progress);
  if (side) turn((side === -1) === settings.rtl ? 1 : -1);
}

const tracker = new Tracker($("camera"), {
  onFrame(frame) {
    if (source === "head") return onTilt(frame);
    calibration.feed(frame);
    if (source !== "eyes" || !model) return;
    if (frame.features) faceSeenAt = frame.t;
    const raw = frame.features ? model.predict(frame.features, frame.glare) : null;
    if (raw) eyesReadAt = frame.t;
    if (!paused)
      setStatus(
        frame.t - faceSeenAt > 1500 ? "Can't see your face"
          : frame.t - eyesReadAt > 1500 ? "Glare on your glasses"
            : "Following your eyes",
      );
    if (!raw) {
      gazeFilter.next({ t: frame.t, x: null, y: null, blink: frame.blink, blinkLimit: model.blinkLimit });
      onGaze({ t: frame.t, x: null, y: null });
      return;
    }
    // Filtered as fractions of the window so it behaves the same on any screen.
    const smooth = gazeFilter.next({
      t: frame.t,
      x: (raw.x + drift.x) / innerWidth,
      y: (raw.y + drift.y) / innerHeight,
      blink: frame.blink,
      blinkLimit: model.blinkLimit,
    });
    onGaze({
      t: frame.t,
      x: smooth.x === null ? null : smooth.x * innerWidth,
      y: smooth.y === null ? null : smooth.y * innerHeight,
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
  if (source !== "off" || next === "off") {
    tracker.stop();
    calibration.setStream(null);
    calibration.cancel();
    model = null;
  }
  source = next;
  paused = false;
  detector.startPage({ spread: visibleCount === 2 || isWide($("page")) });
  setRing("reading", 0);
  setEndZone("reading");
  $("gaze-dot").hidden = true;
  $("recentre").hidden = next !== "eyes";
  $("recalibrate").hidden = next !== "eyes";
  $("toggle-eyes").textContent = next === "eyes" ? "Stop using my eyes" : "Use my eyes";
  $("toggle-head").textContent = next === "head" ? "Stop using my head" : "Use my head";
  $("toggle-mouse").setAttribute("aria-pressed", String(next === "mouse"));
  setStatus({ off: "Eyes off", eyes: "Starting the camera", head: "Starting the camera", mouse: "Following your mouse" }[next]);
  if (next === "mouse") followMouse();
}

async function startCamera(mode) {
  setSource(mode);
  try {
    await tracker.start();
  } catch (error) {
    if (source !== mode) return false;
    console.warn(error);
    setSource("off");
    toast(error.message, 6000);
    return false;
  }
  return source === mode;
}

async function useHead() {
  tiltDetector.reset();
  if (!(await startCamera("head"))) return;
  beginReading();
  toast(`Tilt your head ${settings.rtl ? "left" : "right"} for the next page, ${settings.rtl ? "right" : "left"} to go back.`, 6000);
}

async function useEyes() {
  if (!(await startCamera("eyes"))) return;
  calibration.setStream(tracker.stream);
  const saved = loadSavedModel();
  if (saved) {
    model = saved;
    drift = { x: 0, y: 0 };
    beginReading();
    setStatus("Following your eyes");
    toast("Loaded saved calibration. Press C to re-centre or R to recalibrate.", 4500);
    return;
  }
  await recalibrate();
}

async function recalibrate() {
  if (source !== "eyes" || calibration.open) return;
  model = null;
  calibration.setStream(tracker.stream);
  const result = await calibration.full(pageRect);
  if (source !== "eyes") return;
  if (!result) {
    setSource("off");
    return;
  }
  model = result;
  saveModel(result);
  drift = { x: 0, y: 0 };
  beginReading();
}

async function recentre() {
  if (source !== "eyes" || !model || calibration.open) return;
  const result = await calibration.recentre(model.predict);
  if (source !== "eyes" || !model) return;
  if (result) {
    drift = result;
    toast("Re-centred.", 1800);
  } else {
    toast("Could not re-centre. The old setting is still in use.");
  }
  beginReading();
}

function beginReading() {
  tiltDetector.reset();
  faceSeenAt = eyesReadAt = performance.now();
  gazeFilter.reset();
  detector.startPage({ spread: visibleCount === 2 || isWide($("page")) });
  measurePage();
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
  setEndZone("reading");
  setStatus(paused ? "Paused" : { mouse: "Following your mouse", eyes: "Following your eyes", head: "Tilt your head to turn" }[source]);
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
$("scrubber").addEventListener("input", (event) => {
  const target = Number(event.target.value) - 1;
  if (target !== index && target >= 0 && target < pages.length) {
    lastAutoTurn = -Infinity;
    showPage(target);
  }
});
$("scrubber").addEventListener("change", (event) => event.target.blur());
$("toggle-layout").addEventListener("click", () => changeSettings({ doublePage: !settings.doublePage }));
$("toggle-eyes").addEventListener("click", () => (source === "eyes" ? setSource("off") : useEyes()));
$("toggle-head").addEventListener("click", () => (source === "head" ? setSource("off") : useHead()));
$("toggle-mouse").addEventListener("click", () => setSource(source === "mouse" ? "off" : "mouse"));
$("recentre").addEventListener("click", recentre);
$("recalibrate").addEventListener("click", recalibrate);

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
    Home: () => { lastAutoTurn = -Infinity; showPage(0); },
    End: () => { lastAutoTurn = -Infinity; showPage(pages.length - 1); },
    " ": () => turn(1),
    p: togglePause,
    c: recentre,
    r: recalibrate,
    d: () => changeSettings({ doublePage: !settings.doublePage }),
    h: () => (source === "head" ? setSource("off") : useHead()),
    m: () => setSource(source === "mouse" ? "off" : "mouse"),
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
    const saved = loadSavedModel();
    if (saved) {
      model = saved;
      drift = { x: 0, y: 0 };
      beginReading();
      toast("Loaded saved calibration for this window size.", 3200);
      return;
    }
    toast("The window changed size, so your eyes need setting up again.", 5000);
    recalibrate();
  }, 600);
});

function showWaits() {
  $("tilt-hold-value").textContent = `${(settings.tiltHoldMs / 1000).toFixed(1)}s`;
  // The eye wait follows reading pace, so quote it for a 10 second page.
  $("patience-value").textContent = `about ${(dwellFor(settings, 10000) / 1000).toFixed(1)}s`;
}

$("open-settings").addEventListener("click", () => {
  document.querySelector(`[name=direction][value=${settings.rtl ? "rtl" : "ltr"}]`).checked = true;
  document.querySelector(`[name=layout][value=${settings.doublePage ? "double" : "single"}]`).checked = true;
  $("cover-offset").checked = settings.coverOffset;
  $("patience").value = settings.patience;
  $("tilt-hold").value = settings.tiltHoldMs / 1000;
  showWaits();
  $("show-gaze").checked = settings.showGaze;
  $("glasses").checked = settings.glasses;
  $("settings").showModal();
});
$("settings").addEventListener("input", () => {
  changeSettings({
    rtl: document.querySelector("[name=direction]:checked").value === "rtl",
    doublePage: document.querySelector("[name=layout]:checked").value === "double",
    coverOffset: $("cover-offset").checked,
    patience: Number($("patience").value),
    tiltHoldMs: Math.round(Number($("tilt-hold").value) * 1000),
    showGaze: $("show-gaze").checked,
    glasses: $("glasses").checked,
  });
  showWaits();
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
if (book?.archive) {
  const file = await fetch("book/archive");
  if (file.ok && !pages.length) await openFiles([new File([await file.blob()], book.name)]);
} else if (book && !pages.length)
  openBook(book.pages.map((name, i) => ({ name, url: `book/${i}` })), book.name);
