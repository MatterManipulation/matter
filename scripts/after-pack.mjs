// electron-builder's afterPack: templates and example quarks, which
// electron-builder's own `files` filters would drop `.gitignore` from.
import { cp } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { isGenerated } from "../src/sdk/build/generated.ts";
import { LAYOUTS } from "./app-layout.mjs";

const root = resolve(import.meta.dirname, "..");

export default async function afterPack({ appOutDir, packager, electronPlatformName }) {
  const folder =
    electronPlatformName === "darwin"
      ? join(appOutDir, `${packager.appInfo.productFilename}.app`)
      : appOutDir;
  const app = join(folder, LAYOUTS[electronPlatformName].files);
  // What tools made in a template or a quark (packages a test linked, builds)
  // isn't its source, and a link loop there would stop the build.
  const source = (path) => !relative(root, path).split(sep).some(isGenerated);
  // Here, not through `files`, which always leaves out .gitignore, and a quark
  // repository made from the template needs its own.
  await cp(join(root, "templates"), join(app, "templates"), { recursive: true, filter: source });
  // The preinstalled quarks' source, which the workshop shows agents as worked examples.
  await cp(join(root, "quarks"), join(app, "quarks"), { recursive: true, filter: source });
}
