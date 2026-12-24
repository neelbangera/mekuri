// npm run app: builds dist/mekuri.app for this Mac.
// npm run dmg: the same, then packs it into a disk image to share.
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
// Electron's and Chromium's licences have to travel with the app.
await copyFile(`${folder}/LICENSE`, `${target}/Contents/Resources/LICENSE.electron.txt`);
await copyFile(`${folder}/LICENSES.chromium.html`, `${target}/Contents/Resources/LICENSES.chromium.html`);
await rm(folder, { recursive: true });
// Not notarised: that needs a paid Apple developer account. Other Macs ask the
// user to approve it once in System Settings.
execFileSync("codesign", ["--force", "--deep", "--sign", "-", target], { stdio: "inherit" });
console.log(`Built ${target}`);

if (process.argv.includes("--dmg")) {
  const { version } = JSON.parse(await readFile(`${root}package.json`, "utf8"));
  const dmg = `${root}dist/mekuri-${version}-${process.arch}.dmg`;
  const stage = await mkdtemp(join(tmpdir(), "mekuri-dmg-"));
  try {
    execFileSync("ditto", [target, `${stage}/mekuri.app`]);
    await symlink("/Applications", `${stage}/Applications`);
    execFileSync("hdiutil", ["create", "-volname", "mekuri", "-srcfolder", stage, "-fs", "HFS+", "-format", "UDZO", "-ov", dmg], { stdio: "inherit" });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  console.log(`Built ${dmg}`);
}
