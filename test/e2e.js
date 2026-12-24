// npm run test:e2e: drives the real app in Chrome. The webcam is a drawing of a
// face (synthetic-face.js), and everything after that is the real thing: the
// MediaPipe tracker, calibration, the gaze model and the page turns.
//
// Needs Google Chrome and a network connection for the face model.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { serve } from "../serve.js";
import { zipSync } from "../vendor/fflate.js";
import { installSyntheticFace } from "./synthetic-face.js";

const server = await serve();
const origin = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADED });

async function open({ face = true, url = origin } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.problems = [];
  page.hosts = new Set();
  page.on("pageerror", (error) => page.problems.push(error.message));
  page.on("response", (response) => page.hosts.add(new URL(response.url()).host));
  if (face) await page.addInitScript(installSyntheticFace);
  await page.addInitScript(() => {
    window.__blocked = [];
    addEventListener("securitypolicyviolation", (e) => window.__blocked.push(e.blockedURI));
  });
  await page.goto(url);
  return page;
}

const counter = (page) => page.textContent("#counter");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForPage(page, label, ms = 8000) {
  const started = Date.now();
  while ((await counter(page)) !== label) {
    if (Date.now() - started > ms) return null;
    await sleep(30);
  }
  return Math.max(1, Date.now() - started); // never 0, which would read as a failure
}

// Looks at a point given as fractions of the comic page.
const look = (page, u, v) =>
  page.evaluate(([u, v]) => {
    const box = document.getElementById("page").getBoundingClientRect();
    window.__look = { x: box.left + box.width * u, y: box.top + box.height * v };
  }, [u, v]);

async function startEyes(page) {
  await page.click("#toggle-eyes");
  await page.waitForSelector("#cal-go:visible");
  // A good subject: always looks at the dot.
  await page.evaluate(() => {
    const dot = document.getElementById("cal-dot");
    const follow = () => {
      if (!dot.hidden && !document.getElementById("calibration").hidden)
        window.__look = { x: parseFloat(dot.style.left), y: parseFloat(dot.style.top) };
      requestAnimationFrame(follow);
    };
    follow();
  });
  await page.waitForFunction(() => document.getElementById("cal-title").textContent.startsWith("Teach"));
  await page.click("#cal-go");
  await page.waitForFunction(
    () => /works well|Good enough|rough|didn't work/.test(document.getElementById("cal-title").textContent),
    null, { timeout: 90000 },
  );
  const verdict = await page.textContent("#cal-title");
  const detail = await page.textContent("#cal-text");
  return { verdict, detail };
}

const tests = {
  async "opens a CBZ with its pages in order"() {
    const page = await open({ face: false });
    const svg = (w) => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="9"/>`);
    // Encode real PNGs in the browser, each with a width that identifies it.
    const png = async (w) =>
      Uint8Array.from(await page.evaluate(async (w) => {
        const canvas = new OffscreenCanvas(w, 300);
        canvas.getContext("2d").fillRect(0, 0, w, 300);
        return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())];
      }, w));
    const cbz = zipSync({
      "p10.png": await png(210), "p2.png": await png(202), "p1.png": await png(201),
      "ComicInfo.xml": svg(1), "__MACOSX/p1.png": svg(1),
    });
    await page.setInputFiles("#file-input", { name: "book.cbz", mimeType: "application/zip", buffer: Buffer.from(cbz) });
    await page.waitForSelector("#reader:visible");
    const widths = [];
    for (let i = 1; i <= 3; i++) {
      await waitForPage(page, `${i} / 3`);
      await page.waitForFunction(() => document.getElementById("page").complete);
      await sleep(100);
      widths.push(await page.evaluate(() => document.getElementById("page").naturalWidth));
      await page.keyboard.press("ArrowLeft");
    }
    assert.deepEqual(widths, [201, 202, 210]);
    assert.equal(await counter(page), "3 / 3", "stays on the last page");
    return page;
  },

  async "opens a folder given at launch, with chapters, and remembers the page"() {
    const folder = await mkdtemp(join(tmpdir(), "mekuri-"));
    const dot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    for (const chapter of ["c10: Last", "c2: First"]) {
      await mkdir(join(folder, chapter));
      for (const name of ["1.png", "2.png"]) await writeFile(join(folder, chapter, name), dot);
    }
    await writeFile(join(folder, "secret.txt"), "no");
    const local = await serve(0, folder);
    const url = `http://localhost:${local.address().port}`;
    try {
      const page = await open({ face: false, url });
      await waitForPage(page, "1 / 4");
      assert.deepEqual(await page.locator("#chapters option").allTextContents(), ["c2: First", "c10: Last"]);
      await page.selectOption("#chapters", { label: "c10: Last" });
      assert.equal(await counter(page), "3 / 4");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await counter(page), "4 / 4");
      await page.reload();
      assert.ok(await waitForPage(page, "4 / 4"), "forgot the page");
      for (const path of ["book/4", "book/secret.txt", "secret.txt"])
        assert.equal((await fetch(`${url}/${path}`)).status, 404, path);
      return page;
    } finally {
      local.closeAllConnections();
      local.close();
      await rm(folder, { recursive: true });
    }
  },

  async "reports a broken archive instead of hanging"() {
    const page = await open({ face: false });
    await page.setInputFiles("#file-input", { name: "bad.cbz", mimeType: "application/zip", buffer: Buffer.from("nope") });
    await page.waitForFunction(() => /could not be opened/.test(document.getElementById("toast").textContent));
    return page;
  },

  async "mouse mode turns the page, and going back makes it more patient"() {
    const page = await open({ face: false });
    await page.click("#open-demo");
    await page.click("#toggle-mouse");
    for (const [x, y] of [[850, 120], [850, 400], [600, 420]]) {
      await page.mouse.move(x, y);
      await sleep(900);
    }
    assert.equal(await counter(page), "1 / 5");
    await page.mouse.move(560, 740);
    assert.ok(await waitForPage(page, "2 / 5"), "did not turn");
    await page.keyboard.press("ArrowRight");
    assert.equal(await counter(page), "1 / 5");
    const { patience } = await page.evaluate(() => JSON.parse(localStorage.getItem("mekuri")));
    assert.ok(patience > 1.4, `patience is ${patience}`);
    return page;
  },

  async "a blocked camera explains itself"() {
    const page = await open({ face: false });
    await page.evaluate(() => {
      MediaDevices.prototype.getUserMedia = async () => { throw new DOMException("no", "NotAllowedError"); };
    });
    await page.click("#open-demo");
    await page.click("#toggle-eyes");
    await page.waitForFunction(() => /camera is blocked/.test(document.getElementById("toast").textContent));
    assert.equal(await page.textContent("#toggle-eyes"), "Use my eyes");
    return page;
  },

  async "a drawn face calibrates and reads the whole demo by eye"() {
    const page = await open();
    await page.click("#open-demo");
    const { verdict, detail } = await startEyes(page);
    console.log(`    ${verdict}: ${detail}`);
    assert.match(verdict, /works well|Good enough/);
    await look(page, 0.8, 0.15);
    await page.click("#cal-go");

    const read = async (points, ms = 380) => {
      for (const [u, v] of points) {
        await look(page, u, v);
        await sleep(ms);
      }
    };
    const down = [
      [0.8, 0.1], [0.6, 0.2], [0.3, 0.15], [0.2, 0.25], [0.8, 0.45], [0.65, 0.5],
      [0.35, 0.45], [0.2, 0.55], [0.85, 0.75], [0.7, 0.85],
    ];
    const waits = [];

    // Page 1, with an early peek at the last panel and a blink on the way.
    await read(down.slice(0, 6));
    await look(page, 0.2, 0.85);
    await sleep(400);
    await read(down.slice(4));
    assert.equal(await counter(page), "1 / 5", "turned before the last panel");
    await look(page, 0.22, 0.85);
    await sleep(300);
    await page.evaluate(() => { window.__face.shut = true; });
    await sleep(150);
    await page.evaluate(() => { window.__face.shut = false; });
    waits.push(await waitForPage(page, "2 / 5"));
    assert.ok(waits.at(-1), "page 1 never turned");

    // Page 2: leaving the desk while on the last panel must not turn it.
    await read(down);
    await look(page, 0.22, 0.85);
    await sleep(300);
    await page.evaluate(() => { window.__face.visible = false; });
    await page.waitForFunction(() => /Can't see/.test(document.getElementById("status").textContent));
    await sleep(2500);
    assert.equal(await counter(page), "2 / 5", "turned with nobody there");
    await page.evaluate(() => { window.__face.visible = true; });
    waits.push(await waitForPage(page, "3 / 5"));
    assert.ok(waits.at(-1), "page 2 never turned");

    // Page 3 is a splash.
    await read([[0.5, 0.15], [0.4, 0.2], [0.5, 0.5], [0.45, 0.55], [0.5, 0.45], [0.5, 0.6]]);
    await look(page, 0.35, 0.88);
    waits.push(await waitForPage(page, "4 / 5"));
    assert.ok(waits.at(-1), "page 3 never turned");

    // Page 4 is a spread: the bottom of its first page is not the end.
    await read([[0.85, 0.15], [0.65, 0.3], [0.85, 0.7]]);
    await look(page, 0.62, 0.8);
    await sleep(3000);
    assert.equal(await counter(page), "4 / 5", "turned half way through the spread");
    await read([[0.35, 0.15], [0.15, 0.25], [0.35, 0.4], [0.35, 0.75]]);
    await look(page, 0.13, 0.85);
    waits.push(await waitForPage(page, "5 / 5"));
    assert.ok(waits.at(-1), "page 4 never turned");
    console.log(`    waited ${waits.map((w) => `${(w / 1000).toFixed(1)}s`).join(", ")} on the last panels`);

    // The last page has nowhere to go.
    await read(down, 250);
    await look(page, 0.22, 0.85);
    await page.waitForFunction(() => /last page/.test(document.getElementById("toast").textContent));
    assert.equal(await counter(page), "5 / 5");

    // Re-centre works, saved calibration reloads instantly, and resize asks for a fresh calibration.
    await page.keyboard.press("c");
    await page.waitForSelector("#calibration", { state: "visible" });
    await page.waitForSelector("#calibration", { state: "hidden", timeout: 8000 });

    // Turning eyes off and back on reuses saved calibration for the same window size.
    await page.click("#toggle-eyes");
    await page.waitForFunction(() => document.getElementById("status").textContent === "Eyes off");
    await page.click("#toggle-eyes");
    await page.waitForFunction(() => /Loaded saved calibration/.test(document.getElementById("toast").textContent));
    assert.equal(await page.evaluate(() => document.getElementById("calibration").hidden), true);

    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForFunction(() => document.getElementById("cal-title").offsetParent &&
      document.getElementById("cal-title").textContent.startsWith("Teach"));
    // Live camera preview is visible in calibration intro.
    assert.equal(await page.evaluate(() => document.getElementById("cal-preview-wrap").hidden), false);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("status").textContent === "Eyes off");
    assert.equal(await page.evaluate(() => document.getElementById("camera").srcObject), null, "camera left on");
    return page;
  },

  async "glare on one lens is noticed and the other eye still works"() {
    const page = await open();
    await page.evaluate(() => { window.__face.glare = [true, false]; });
    await page.click("#open-demo");
    await page.click("#toggle-eyes");
    await page.waitForFunction(() => /Glare on your right lens/.test(document.getElementById("cal-face-badge").textContent));
    await page.click("#cal-cancel");
    const { verdict, detail } = await startEyes(page);
    console.log(`    ${verdict}: ${detail.replaceAll("\n", " ")}`);
    assert.match(verdict, /works well|Good enough/);
    assert.match(detail, /glare on your right lens/);
    await page.click("#cal-go");
    for (const [u, v] of [[0.8, 0.1], [0.3, 0.15], [0.8, 0.45], [0.25, 0.5], [0.85, 0.75]]) {
      await look(page, u, v);
      await sleep(600);
    }
    assert.equal(await counter(page), "1 / 5");
    await look(page, 0.22, 0.85);
    assert.ok(await waitForPage(page, "2 / 5"), "did not turn");
    // Both lenses gone: say so, and do not turn on guesses.
    await page.evaluate(() => { window.__face.glare = [true, true]; });
    await page.waitForFunction(() => /Glare on your glasses/.test(document.getElementById("status").textContent));
    await sleep(2500);
    assert.equal(await counter(page), "2 / 5");
    return page;
  },

  async "tilting the head turns pages both ways, through glare"() {
    const page = await open();
    await page.evaluate(() => { window.__face.glare = [true, true]; });
    await page.click("#open-demo");
    await page.click("#toggle-head");
    await page.waitForFunction(() => /Tilt your head/.test(document.getElementById("status").textContent), null, { timeout: 60000 });
    await sleep(1500);
    // Leaning towards the reader's left shoulder lowers the right of the picture.
    const tilt = async (roll) => {
      await page.evaluate((r) => { window.__face.roll = r; }, roll);
      await sleep(900);
      await page.evaluate(() => { window.__face.roll = 0; });
      await sleep(700);
    };
    assert.equal(await counter(page), "1 / 5");
    await tilt(18);
    assert.equal(await counter(page), "2 / 5");
    await tilt(18);
    assert.equal(await counter(page), "3 / 5");
    await tilt(-18);
    assert.equal(await counter(page), "2 / 5");
    // A longer hold set in Settings applies at once, and is remembered.
    await page.click("#open-settings");
    await page.fill("#tilt-hold", "1.5");
    assert.equal(await page.textContent("#tilt-hold-value"), "1.5s");
    await page.click("#settings .primary");
    await sleep(1200);
    await tilt(18);
    assert.equal(await counter(page), "2 / 5", "ignored the longer hold");
    await page.evaluate(() => { window.__face.roll = 18; });
    assert.ok(await waitForPage(page, "3 / 5"), "long hold never turned");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("mekuri")).tiltHoldMs), 1500);
    await page.click("#toggle-head");
    assert.equal(await page.evaluate(() => document.getElementById("camera").srcObject), null, "camera left on");
    return page;
  },

  async "two-page spread mode pairs portrait pages, skips wide spreads, and scrubs"() {
    const page = await open({ face: false });
    await page.click("#open-demo");
    await waitForPage(page, "1 / 5");
    await page.click("#toggle-layout");
    // Cover offset keeps page 1 solo.
    assert.equal(await counter(page), "1 / 5");
    assert.equal(await page.evaluate(() => document.getElementById("page-next").hidden), true);
    // Turning forward shows pages 2–3 paired.
    await page.keyboard.press("ArrowLeft");
    assert.ok(await waitForPage(page, "2–3 / 5"), `counter was ${await counter(page)}`);
    assert.equal(await page.evaluate(() => document.getElementById("page-next").hidden), false);
    // Page 4 of the demo is a wide spread, so it stays solo.
    await page.keyboard.press("ArrowLeft");
    assert.ok(await waitForPage(page, "4 / 5"), `counter was ${await counter(page)}`);
    assert.equal(await page.evaluate(() => document.getElementById("page-next").hidden), true);
    // Jumping via the scrubber moves straight to page 5.
    await page.evaluate(() => {
      const s = document.getElementById("scrubber");
      s.value = "5";
      s.dispatchEvent(new Event("input"));
    });
    assert.ok(await waitForPage(page, "5 / 5"));
    return page;
  },

  async "nothing is sent anywhere except to fetch the face model"() {
    const page = await open();
    await page.click("#open-demo");
    await page.click("#toggle-eyes");
    await page.waitForSelector("#cal-go:visible");
    await sleep(8000);
    const blocked = await page.evaluate(() => window.__blocked);
    console.log(`    reached: ${[...page.hosts].join(", ")}`);
    console.log(`    blocked: ${[...new Set(blocked)].join(", ") || "nothing tried"}`);
    const allowed = new Set([new URL(origin).host, "cdn.jsdelivr.net", "storage.googleapis.com", ""]);
    assert.deepEqual([...page.hosts].filter((host) => !allowed.has(host)), []);
    // The policy has to be what stops it, whether or not the library tried.
    const refused = await page.evaluate(() =>
      fetch("https://odml.pa.googleapis.com/v1/log", { method: "POST", mode: "no-cors" }).then(() => false, () => true));
    assert.ok(refused, "the metrics endpoint is reachable");
    // Being offline would also refuse it, so check the policy was the reason.
    await page.waitForFunction(() => window.__blocked.some((uri) => uri.includes("odml.pa.googleapis.com")), null, { timeout: 3000 });
    return page;
  },
};

let failed = 0;
for (const [name, body] of Object.entries(tests)) {
  if (process.argv[2] && !name.includes(process.argv[2])) continue;
  console.log(`• ${name}`);
  try {
    const page = await body();
    assert.deepEqual(page.problems, [], "errors on the page");
    await page.context().close();
    console.log("    ok");
  } catch (error) {
    failed++;
    console.log(`    FAILED: ${error.message}`);
  }
}
await browser.close();
server.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
