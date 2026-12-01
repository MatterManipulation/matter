// Matter as electron-builder lays it out on each system, named as
// package.json's build names it: the scripts that make, install and check the
// app find its parts here.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { platformOf } from "../src/platforms.ts";

const { build } = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"));

/** The app's folder, and where Matter's own files and its executable are in
 * it: Matter.app on a Mac, the unpacked folder on Linux and Windows; and the
 * system's name to electron-builder, in its flag and its output folders. */
export const LAYOUTS = {
  darwin: {
    builder: "mac",
    folder: `${build.productName}.app`,
    files: "Contents/Resources/app",
    executable: `Contents/MacOS/${build.productName}`,
  },
  linux: {
    builder: "linux",
    folder: build.productName,
    files: "resources/app",
    executable: build.linux.executableName,
  },
  win32: {
    builder: "win",
    folder: build.productName,
    files: "resources/app",
    executable: `${build.productName}.exe`,
  },
};

/** The machine this runs on, which `pnpm package` makes the app for. */
export function thisMachine() {
  const platform = platformOf(process.platform, process.arch);
  if (!platform)
    throw new Error(
      `Matter runs on macOS, Linux and Windows, on arm64 or x64; not ${process.platform}-${process.arch}`,
    );
  return { platform: process.platform, arch: process.arch, layout: LAYOUTS[process.platform] };
}

/** The app's folder electron-builder leaves in `release` with `--dir`. */
export function builtApp(release, { platform, arch }) {
  const { builder, folder } = LAYOUTS[platform];
  const named = arch === "arm64" ? `${builder}-arm64` : builder;
  return platform === "darwin" ? join(release, named, folder) : join(release, `${named}-unpacked`);
}
