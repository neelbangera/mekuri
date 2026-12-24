// Turns whatever the reader opened (images, a folder, CBZ files) into an
// ordered list of pages.
import { unzip } from "../vendor/fflate.js";

export const TYPES = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
  gif: "image/gif", avif: "image/avif", bmp: "image/bmp",
};
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export const extension = (name) => /\.([^./]+)$/.exec(name)?.[1].toLowerCase() ?? "";

export function isPage(path) {
  const parts = path.split("/");
  const hidden = parts.some((p) => p.startsWith(".") || p === "__MACOSX");
  return !hidden && Object.hasOwn(TYPES, extension(path));
}

/** page2 comes before page10, and folders keep their pages together. */
export function comparePaths(a, b) {
  const x = a.split("/");
  const y = b.split("/");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = collator.compare(x[i], y[i]);
    if (order) return order;
  }
  return x.length - y.length;
}

const unzipImages = (bytes) =>
  new Promise((resolve, reject) =>
    unzip(bytes, { filter: (file) => isPage(file.name) }, (error, files) =>
      error ? reject(error) : resolve(files),
    ),
  );

/** @returns {Promise<{ name: string, blob: Blob }[]>} */
export async function readFiles(files) {
  const pages = [];
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    if (["cbz", "zip"].includes(extension(file.name))) {
      let entries;
      try {
        entries = await unzipImages(new Uint8Array(await file.arrayBuffer()));
      } catch {
        throw new Error(`${file.name} could not be opened. It may be damaged, or a renamed RAR file.`);
      }
      for (const [name, bytes] of Object.entries(entries))
        pages.push({
          name: `${path}/${name}`,
          blob: new Blob([bytes], { type: TYPES[extension(name)] }),
        });
    } else if (isPage(path)) {
      pages.push({ name: path, blob: file });
    }
  }
  return pages.sort((a, b) => comparePaths(a.name, b.name));
}
