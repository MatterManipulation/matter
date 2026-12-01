import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";

type Entry = { mode: number; hash?: string; link?: string };

/** Every path and its mode, with each file's hash or a link's own target. */
export async function homeTree(home: string): Promise<Record<string, Entry>> {
  const tree: Record<string, Entry> = Object.create(null);
  tree["."] = { mode: (await lstat(home)).mode };
  for (const entry of await readdir(home, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(home, path).split(sep).join("/");
    tree[entry.isDirectory() ? `${name}/` : name] = {
      mode: (await lstat(path)).mode,
      ...(entry.isFile()
        ? {
            hash: createHash("sha256")
              .update(await readFile(path))
              .digest("hex"),
          }
        : {}),
      ...(entry.isSymbolicLink() ? { link: await readlink(path) } : {}),
    };
  }
  return tree;
}
