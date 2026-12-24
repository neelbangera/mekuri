// npm run test:app: drives the built Mac app (run npm run app first), with a
// drawn face as the webcam and a throwaway settings folder.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";
import { zipSync } from "../vendor/fflate.js";
import { installSyntheticFace } from "./synthetic-face.js";

// APP=/path/to/mekuri.app tests another copy, such as one inside a disk image.
const executablePath = process.env.APP
  ? join(process.env.APP, "Contents/MacOS/mekuri")
  : fileURLToPath(new URL("../dist/mekuri.app/Contents/MacOS/mekuri", import.meta.url));
const temp = await mkdtemp(join(tmpdir(), "mekuri-app-"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const launch = async () => {
  const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${join(temp, "data")}`] });
  const page = await app.firstWindow();
  await page.waitForLoadState();
  return { app, page };
};
const shows = (page, label) =>
  page.waitForFunction((l) => document.getElementById("counter").textContent === l, label, { timeout: 8000 });
const openFile = (app, path) =>
  app.evaluate(({ app }, p) => { app.emit("open-file", { preventDefault() {} }, p); }, path);

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let running;
try {
  await mkdir(join(temp, "Book"));
  for (const name of ["1.png", "2.png", "3.png"]) await writeFile(join(temp, "Book", name), png);
  await writeFile(join(temp, "Comic.cbz"), zipSync({ "1.png": png, "2.png": png }));

  let { app, page } = (running = await launch());
  assert.ok(await page.isVisible("#home"), "first run should start on the home screen");
  assert.ok(await page.evaluate(() => isSecureContext && Boolean(navigator.mediaDevices)), "no camera support");
  console.log("ok: starts on the home screen");

  await openFile(app, join(temp, "Comic.cbz"));
  await shows(page, "1 / 2");
  console.log("ok: opens a CBZ");
  await openFile(app, join(temp, "Book"));
  await shows(page, "1 / 3");
  await page.keyboard.press("ArrowLeft");
  await shows(page, "2 / 3");
  console.log("ok: opens a folder");
  await app.close();

  ({ app, page } = running = await launch());
  await shows(page, "2 / 3");
  console.log("ok: reopens the last book at the same page");

  await app.context().addInitScript(installSyntheticFace);
  await page.reload();
  await shows(page, "2 / 3");
  await page.click("#toggle-head");
  await page.waitForFunction(() => /Tilt your head/.test(document.getElementById("status").textContent), null, { timeout: 60000 });
  await sleep(2500);
  await page.evaluate(() => { window.__face.roll = 18; });
  await shows(page, "3 / 3");
  console.log("ok: tilting the head turns the page");
  const refused = await page.evaluate(() => fetch("https://example.com", { mode: "no-cors" }).then(() => false, () => true));
  assert.ok(refused, "the app can reach other sites");
  assert.equal(await page.evaluate(() => fetch("/manga/x.png").then((r) => r.status)), 404);
  console.log("ok: cannot reach other sites");
} finally {
  await running?.app.evaluate(({ app }) => app.clearRecentDocuments()).catch(() => {});
  await running?.app.close().catch(() => {});
  await rm(temp, { recursive: true, force: true });
}
