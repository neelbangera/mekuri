// A tiny static server for local use. Browsers only allow the webcam on https
// or localhost, so opening index.html straight from disk will not work.
import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, extname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TYPES as IMAGES, comparePaths, extension, isPage } from "./src/library.js";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

/** Every image under a folder, in reading order, as paths relative to it. */
async function listPages(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .filter(isPage)
    .sort(comparePaths);
}

/**
 * Answers requests for the app's own files and for one book.
 * @param path optional folder of images, or a CBZ or ZIP, to open by itself
 * @returns a function from a URL path to { status, type, body }
 */
export async function library(path = null) {
  const archive = Boolean(path) && (await stat(path)).isFile();
  const pages = path && !archive ? await listPages(path) : [];
  const book = JSON.stringify(path && { name: basename(path), archive, pages });
  return async (pathname) => {
    try {
      if (pathname === "/book.json") return { status: 200, type: "application/json", body: book };
      if (archive && pathname === "/book/archive")
        return { status: 200, type: "application/zip", body: await readFile(path) };
      // Pages are asked for by number, so nothing else in the folder is exposed.
      const number = /^\/book\/(\d+)$/.exec(pathname)?.[1];
      if (number)
        return { status: 200, type: IMAGES[extension(pages[number])], body: await readFile(join(path, pages[number])) };
      const name = pathname === "/" ? "index.html" : decodeURIComponent(pathname);
      const file = normalize(join(ROOT, name));
      const type = TYPES[extname(file)];
      if (!file.startsWith(ROOT) || file.slice(ROOT.length - 1).includes(`${sep}.`) || !type)
        throw new Error("not served");
      return { status: 200, type, body: await readFile(file) };
    } catch {
      return { status: 404, type: "text/plain", body: "Not found" };
    }
  };
}

/** @param path optional manga folder or CBZ for the app to open by itself */
export async function serve(port = 0, path = null) {
  const respond = await library(path);
  const server = createServer(async (request, response) => {
    // Refuse other host names, so a website cannot point its own domain here
    // and read the manga.
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.host);
    const { status, type, body } = local && URL.canParse(request.url, "http://localhost")
      ? await respond(new URL(request.url, "http://localhost").pathname)
      : { status: 404, type: "text/plain", body: "Not found" };
    response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    response.end(body);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2] ? resolve(process.argv[2]) : null;
  const server = await serve(Number(process.env.PORT ?? 8123), folder);
  console.log(`mekuri is at http://localhost:${server.address().port}`);
}
