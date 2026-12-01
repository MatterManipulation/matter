// A watch on a folder that costs only what can change a build in it: on
// Linux, Node watches a tree file by file, each against a per-user limit, so a
// recursive watch on a folder holding node_modules holds one per package file.

import { type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { join } from "node:path";

/** A watch `watchFolder` started. */
export interface FolderWatch {
  /** Watches exactly these folders besides, each without its subfolders, as
   * for a file read from a package: those new to the list start, those made
   * again since the last call start again, and those no longer on it stop. */
  alone(folders: Iterable<string>): void;
  close(): void;
}

/** Watches `folder`'s own entries, and each folder in it that `whole` picks
 * with everything below it, made before the watch or after. `changed` hears
 * each changed path, absolute: a top-level entry `whole` passes over is heard
 * as itself, and nothing below it is watched. */
export function watchFolder(
  folder: string,
  whole: (name: string) => boolean,
  changed: (path: string) => void,
): FolderWatch {
  const report = (base: string) => (_event: string, name: string | null) => {
    if (name) changed(join(base, name));
  };
  /** Each folder watched whole, by its name. */
  const trees: Watched = new Map();
  const follow = (name: string) => {
    const path = join(folder, name);
    if (whole(name)) rewatch(trees, name, path, true, report(path));
    else unwatch(trees, name);
  };
  // Its own entries first, so a folder made while the trees start is heard.
  const own = watch(folder, (_event, name) => {
    if (!name) return;
    const kept = trees.get(name);
    follow(name);
    // A folder still watched whole as it was hears what changes in it itself;
    // its parent hears of it besides when only its times change, as on
    // Windows for every read in it. It is heard here when it comes or goes.
    if (kept && trees.get(name) === kept) return;
    changed(join(folder, name));
  });
  for (const name of readdirSync(folder)) follow(name);

  /** Each folder watched alone, by its path. */
  const alone: Watched = new Map();
  return {
    alone(folders) {
      const wanted = new Set(folders);
      for (const path of alone.keys()) if (!wanted.has(path)) unwatch(alone, path);
      for (const path of wanted) rewatch(alone, path, path, false, report(path));
    },
    close() {
      own.close();
      for (const { watcher } of [...trees.values(), ...alone.values()]) watcher.close();
    },
  };
}

/** Watches by key, each with the folder it was when its watch started. */
type Watched = Map<string, { folder: string; watcher: FSWatcher }>;

/** Keeps `key`'s watch while `path` is still the folder it started on: one
 * removed, or made again in its place, which the old watch can no longer
 * hear, is watched again, and with no folder there the watch ends. */
function rewatch(
  watched: Watched,
  key: string,
  path: string,
  recursive: boolean,
  listener: (event: string, name: string | null) => void,
) {
  const stats = statSync(path, { bigint: true, throwIfNoEntry: false });
  // A folder made again at once often takes the removed one's inode; it was
  // born later. A filesystem with no birth time reports 0, and then nothing
  // proves the folder the one watched, so its watch starts again.
  const folder = stats?.isDirectory()
    ? `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`
    : undefined;
  const proven = stats?.birthtimeNs !== 0n;
  if (proven && watched.get(key)?.folder === folder) return;
  unwatch(watched, key);
  if (folder === undefined) return;
  const watcher = watchOrNone(path, recursive, listener);
  if (watcher) watched.set(key, { folder, watcher });
}

function unwatch(watched: Watched, key: string) {
  watched.get(key)?.watcher.close();
  watched.delete(key);
}

/** A watch on `path`, or none for a path gone before it started. */
function watchOrNone(
  path: string,
  recursive: boolean,
  listener: (event: string, name: string | null) => void,
): FSWatcher | undefined {
  try {
    return watch(path, { recursive }, listener);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
