// npm run app: builds dist/mekuri.app for this Mac.
import { execFileSync } from "node:child_process";
import { rename, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { packager } from "@electron/packager";

const root = fileURLToPath(new URL("..", import.meta.url));
// Only these ship. Anything else, your manga included, stays out of the app.
const SHIPPED = /^\/(app\/main\.js|app|src|vendor|index\.html|style\.css|icon\.svg|serve\.js|package\.json|LICENSE)($|\/)/;

const [folder] = await packager({
  dir: root,
  out: `${root}dist`,
  name: "mekuri",
  platform: "darwin",
  arch: process.arch,
  overwrite: true,
  icon: `${root}app/icon.icns`,
  appBundleId: "com.mekuri.reader",
  appCategoryType: "public.app-category.entertainment",
  ignore: (path) => path !== "" && (!SHIPPED.test(path) || /^\/app\/(?!main\.js)/.test(path)),
  extendInfo: {
    NSCameraUsageDescription: "mekuri watches your head or eyes to turn pages. The video never leaves this Mac.",
    CFBundleDocumentTypes: [
      { CFBundleTypeName: "Comic archive", CFBundleTypeRole: "Viewer", LSHandlerRank: "Alternate", CFBundleTypeExtensions: ["cbz"] },
      { CFBundleTypeName: "Folder", CFBundleTypeRole: "Viewer", LSHandlerRank: "None", LSItemContentTypes: ["public.folder"] },
    ],
  },
});

const target = `${root}dist/mekuri.app`;
await rm(target, { recursive: true, force: true });
await rename(`${folder}/mekuri.app`, target);
await rm(folder, { recursive: true });
// Signed for this Mac only. Sharing it widely would need an Apple developer ID.
execFileSync("codesign", ["--force", "--deep", "--sign", "-", target], { stdio: "inherit" });
console.log(`Built ${target}`);
