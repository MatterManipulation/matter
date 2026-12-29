import { watch } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { onTestFinished } from "vitest";
import { fileCause, removeTree } from "../src/sdk/files.ts";

/** A resolved folder of the running test's own in the system's temporary folder,
 * `matter-<name>-…`, removed once the test ends, passed or failed. Vitest runs
 * this after the test's afterEach hooks, so whatever they stop (a quark host,
 * a process) has let go of it by then. */
export async function tempFolder(name: string): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), `matter-${name}-`)));
  onTestFinished(() =>
    Effect.runPromise(
      removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );
  return folder;
}

/** Writes `files` (path to text) under `root`, and answers `root`. */
export async function writeFiles(root: string, files: Record<string, string>): Promise<string> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

/** The file once it holds `words`: read again at each change of its folder, so
 * the test waits for the write itself. */
export const untilWritten = (file: string, words: string) =>
  Effect.callback<string>((resume) => {
    const check = () =>
      void readFile(file, "utf8").then(
        (text) => text.includes(words) && resume(Effect.succeed(text)),
        () => {},
      );
    const watcher = watch(dirname(file), check);
    check();
    return Effect.sync(() => watcher.close());
  });

/** For `cp`'s filter: a quark's source as Git keeps it, without what a test
 * run links or builds into a fixture's folder (node_modules, Matter's own).
 * Only each entry's own name is read, as `cp` descends into none it filters
 * out: a checkout under `~/.matter` (a Code thread's worktree) has
 * `.matter` above every fixture, which then copied empty. */
export const sourceOnly = (path: string) => {
  const name = basename(path);
  return name !== "node_modules" && !name.startsWith(".matter");
};
