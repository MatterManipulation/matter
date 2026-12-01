// What every quark package a Matter build builds shares with it at run time,
// as one line, which the build defines as `__MATTER_RUNTIME__`: a package
// records it (with `PACKAGE_EPOCH`, src/installer/package-runtime.ts) and is
// built again on a Matter whose line differs.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A hash of a folder's own files, its paths and bytes, without the packages
 * it links to or what Matter's tools generate in it (`.matter`). */
export async function filesDigest(folder: string): Promise<string> {
  const hash = createHash("sha256");
  const files = (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => {
      const parts = relative(folder, file).split(sep);
      return !parts.includes("node_modules") && !parts.includes(".matter");
    })
    .sort();
  for (const file of files)
    hash.update(`${relative(folder, file).split(sep).join("/")}\0`).update(await readFile(file));
  return hash.digest("hex");
}

/** Effect, which backends take from Matter, React and react-dom, whose
 * objects cross between a bundle and Matter, by version; and the module ABI
 * of Electron's Node, which runs quark processes and loads their native
 * modules. */
export async function packageRuntime(root: string): Promise<string> {
  const modules = join(root, "node_modules");
  const version = async (name: string) =>
    `${name}@${JSON.parse(await readFile(join(modules, name, "package.json"), "utf8")).version}`;
  const electron: string = createRequire(join(root, "package.json"))("electron");
  const { stdout } = await run(electron, ["-p", "process.versions.modules"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  return [
    await version("effect"),
    await version("react"),
    await version("react-dom"),
    `abi${stdout.trim()}`,
  ].join(" ");
}
