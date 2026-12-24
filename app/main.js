// The Mac app: the same page as the browser version, in its own window. Files
// are served over a private app:// address, so there is no local web server.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserWindow, Menu, app, dialog, protocol, session, systemPreferences } from "electron";
import { library } from "../serve.js";

const HOME = "app://mekuri/";
const lastBookFile = () => join(app.getPath("userData"), "last-book.json");

// "secure" is what allows the webcam, "standard" gives it lasting storage.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let window = null;
let respond = null;
let requested = null; // a book double-clicked before the app was ready

async function useBook(path) {
  respond = await library(path);
  if (!path) return;
  app.addRecentDocument(path);
  try {
    writeFileSync(lastBookFile(), JSON.stringify(path));
  } catch {
    // Not saved. The app just starts on the home screen next time.
  }
}

async function openBook(path) {
  if (!app.isReady() || !respond) {
    requested = path;
    return;
  }
  try {
    await useBook(path);
  } catch (error) {
    dialog.showErrorBox("That book could not be opened", error.message);
    return;
  }
  if (window) window.loadURL(HOME);
  else createWindow();
}

async function chooseBook() {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    message: "Choose a CBZ, a ZIP, or a folder of images",
    properties: ["openFile", "openDirectory"],
    filters: [{ name: "Comics", extensions: ["cbz", "zip"] }],
  });
  if (!canceled) await openBook(filePaths[0]);
}

function createWindow() {
  window = new BrowserWindow({
    width: 1280, height: 860, minWidth: 760, minHeight: 560,
    backgroundColor: "#18181b",
    title: "mekuri",
  });
  window.on("closed", () => { window = null; });
  // The window only ever shows the app itself.
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(HOME)) event.preventDefault();
  });
  window.loadURL(HOME);
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: "appMenu" },
    {
      label: "File",
      submenu: [
        { label: "Open…", accelerator: "Cmd+O", click: chooseBook },
        { role: "recentDocuments", submenu: [{ role: "clearRecentDocuments" }] },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "togglefullscreen" }, { type: "separator" }, { role: "reload" }, { role: "toggleDevTools" }] },
    { role: "windowMenu" },
  ]));
}

app.on("open-file", (event, path) => {
  event.preventDefault();
  openBook(path);
});
app.on("window-all-closed", () => app.quit());

app.whenReady().then(async () => {
  protocol.handle("app", async (request) => {
    const { status, type, body } = await respond(new URL(request.url).pathname);
    return new Response(body, { status, headers: { "content-type": type, "cache-control": "no-store" } });
  });

  // The camera and full screen are the only things the page may ask for.
  session.defaultSession.setPermissionRequestHandler(async (contents, permission, allow, details) => {
    if (!details.requestingUrl.startsWith(HOME)) return allow(false);
    if (permission === "fullscreen") return allow(true);
    if (permission !== "media" || details.mediaTypes?.includes("audio")) return allow(false);
    allow(await systemPreferences.askForMediaAccess("camera"));
  });

  buildMenu();
  let last = null;
  try {
    last = JSON.parse(readFileSync(lastBookFile(), "utf8"));
  } catch {
    // First run.
  }
  const book = requested ?? (last && existsSync(last) ? last : null);
  await useBook(book).catch(() => useBook(null));
  createWindow();
});
