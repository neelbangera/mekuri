// A tiny static server for local use. Browsers only allow the webcam on https
// or localhost, so opening index.html straight from disk will not work.
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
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

/** @param folder optional manga folder for the app to open by itself */
export async function serve(port = 0, folder = null) {
  const pages = folder ? await listPages(folder) : [];
  const book = JSON.stringify(folder && { name: basename(folder), pages });
  const server = createServer(async (request, response) => {
    try {
      // Refuse other host names, so a website cannot point its own domain here
      // and read the manga.
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.host)) throw new Error("not served");
      const { pathname } = new URL(request.url, "http://localhost");
      if (pathname === "/book.json") {
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(book);
        return;
      }
      // Pages are asked for by number, so nothing else in the folder is exposed.
      const number = /^\/book\/(\d+)$/.exec(pathname)?.[1];
      if (number) {
        const image = await readFile(join(folder, pages[number]));
        response.writeHead(200, { "content-type": IMAGES[extension(pages[number])], "cache-control": "no-store" });
        response.end(image);
        return;
      }
      const name = pathname === "/" ? "index.html" : decodeURIComponent(pathname);
      const path = normalize(join(ROOT, name));
      const type = TYPES[extname(path)];
      if (!path.startsWith(ROOT) || path.slice(ROOT.length - 1).includes(`${sep}.`) || !type)
        throw new Error("not served");
      const body = await readFile(path);
      response.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
      response.end(body);
    } catch {
      response.writeHead(404).end("Not found");
    }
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
