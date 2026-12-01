// electron-builder's afterPack: what a quark build inside the app needs and
// electron-builder's own filters leave out, which `files` can't bring back.
import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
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
  await restoreDropped(join(app, "node_modules"));
}

/** What electron-builder dropped of each package, from the copy pnpm
 * installed, found by its name and version: every `.d.ts`, which the quark
 * build type-checks against, and the packages it bundles, as npm, which
 * Matter runs for a quark's packages, bundles all of its own. Matter's own
 * packages, linked rather than installed, were copied whole. */
async function restoreDropped(modules) {
  const store = join(root, "node_modules", ".pnpm");
  const installed = await readdir(store);
  for (const packageDir of await packagesIn(modules)) {
    const manifest = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
    const key = `${manifest.name.replace("/", "+")}@${manifest.version}`;
    const entry = installed.find((item) => item === key || item.startsWith(`${key}_`));
    if (!entry) continue;
    const copy = join(store, entry, "node_modules", manifest.name);
    await copyDeclarations(copy, packageDir);
    // The installed manifest, as electron-builder rewrites the packed one without the field.
    const installedManifest = JSON.parse(await readFile(join(copy, "package.json"), "utf8"));
    // Not the `.bin` shims pnpm wrote there, which name the checkout.
    if ((installedManifest.bundleDependencies ?? installedManifest.bundledDependencies)?.length)
      await cp(join(copy, "node_modules"), join(packageDir, "node_modules"), {
        recursive: true,
        filter: (path) => !relative(copy, path).split(sep).includes(".bin"),
      });
  }
}

/** The package folders under a node_modules folder, nested ones included. */
async function packagesIn(modules) {
  const found = [];
  for (const entry of await readdir(modules, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const path = join(modules, entry.name);
    const packages = entry.name.startsWith("@")
      ? (await readdir(path, { withFileTypes: true }))
          .filter((item) => item.isDirectory())
          .map((item) => join(path, item.name))
      : [path];
    for (const packageDir of packages)
      found.push(packageDir, ...(await packagesIn(join(packageDir, "node_modules"))));
  }
  return found;
}

/** A package's declaration files, at the same places in its copy. */
async function copyDeclarations(from, to) {
  for (const entry of await readdir(from, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".d.ts")) continue;
    const path = join(entry.parentPath, entry.name);
    const inside = relative(from, path);
    if (inside.split(sep).includes("node_modules")) continue;
    await mkdir(dirname(join(to, inside)), { recursive: true });
    await cp(path, join(to, inside));
  }
}
