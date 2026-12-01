import type { Dirent } from "node:fs";
import { opendir } from "node:fs/promises";
import { join, sep } from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { isGitFailure, runGit } from "../installer/git.ts";
import type { FolderEntry, FolderFound } from "../sdk/agent-controls.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureAccount } from "../sdk/errors.ts";
import { FolderMissing } from "./inside-folder.ts";

class FolderUnreadable extends matterFailure<FolderUnreadable>()("FOLDER_UNREADABLE", {
  fields: { report: Schema.String },
  message: "Matter can't read this conversation's folder",
}) {}

/** How many matches `@` offers at once. */
const FOUND_SHOWN = 12;
/** A folder with more names than this, or that takes longer than this to
 * read, is too large to search through: the person hears so, and nothing
 * more is tried. */
const SEARCH_BOUND = { names: 200_000, ms: 2_000 } as const;
/** Git's list of a repository's files, at most this many bytes of names. */
const LISTED_BYTES = 32 * 1024 * 1024;

/**
 * The entries under `root` that fit `query`, best first, at most
 * `FOUND_SHOWN` (`rankPaths`), as the message box's `@` offers them: in a Git
 * repository, the files Git keeps or would add (`ls-files`), so what it
 * ignores stays out, and the folders that hold them; anywhere else, the
 * folder's own tree, without hidden names or links followed. Each name is
 * ranked as it is read and only the best are kept. Past `bound` it stops,
 * `tooLarge`, with the best it had already found, which a walk has and Git's
 * list doesn't. `leaveOut` names entries at the top of `root` that are left
 * out with all under them: Matter's own in its workshop. A `root` that can't
 * be read is a coded failure (`FOLDER_MISSING`, `FOLDER_UNREADABLE`). The
 * caller's interruption ends Git where it is.
 */
export const folderMatches = Effect.fn("folderMatches")(function* (
  root: string,
  query: string,
  {
    leaveOut = [],
    bound = SEARCH_BOUND,
  }: { leaveOut?: readonly string[]; bound?: { names: number; ms: number } } = {},
) {
  const separator = sep === "\\" ? "\\" : "/";
  const best = bestOf(query);
  const kept = (path: string) => !leaveOut.includes(path.split("/")[0] ?? path);
  const found = (tooLarge: boolean): FolderFound => ({
    ok: true,
    root,
    separator,
    entries: best.entries(),
    ...(tooLarge ? { tooLarge: true as const } : {}),
  });
  const listed = yield* gitFiles(root, bound.ms);
  if (listed === "tooLarge") return found(true);
  if (listed) {
    const folders = new Set<string>();
    let names = 0;
    for (const file of listed) {
      if (!kept(file)) continue;
      for (let at = file.indexOf("/"); at > 0; at = file.indexOf("/", at + 1)) {
        const folder = file.slice(0, at);
        if (folders.has(folder)) continue;
        folders.add(folder);
        names += 1;
        best.offer({ path: folder, folder: true });
      }
      names += 1;
      if (names > bound.names) return found(true);
      best.offer({ path: file, folder: false });
    }
    return found(false);
  }
  return found(yield* walked(root, { kept, offer: best.offer, bound }));
});

/** Git's files; "tooLarge" for a list too long or too slow to read; none
 * where Git can't say (not a repository, no Git), where the folder's own
 * tree is read instead. */
const gitFiles = (root: string, ms: number) =>
  runGit(
    // A repository's own fsmonitor would run its command as Matter.
    ["-c", "core.fsmonitor=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, timeoutMs: ms, maxBytes: LISTED_BYTES },
  ).pipe(
    Effect.map((printed): string[] | "tooLarge" | undefined =>
      printed.toString("utf8").split("\0").filter(Boolean),
    ),
    Effect.catch((error) =>
      error.code === "GIT_OUTPUT_LIMIT" || error.code === "GIT_TIMEOUT"
        ? Effect.succeed("tooLarge" as const)
        : isGitFailure(error.code)
          ? Effect.succeed(undefined)
          : Effect.fail(error),
    ),
  );

/** The best entries for `query` of all offered, by `rankPaths`, holding no
 * more than a few times as many as it keeps. */
function bestOf(query: string) {
  let held: FolderEntry[] = [];
  return {
    offer: (entry: FolderEntry) => {
      held.push(entry);
      if (held.length >= FOUND_SHOWN * 8) held = rankPaths(held, query);
    },
    entries: () => rankPaths(held, query),
  };
}

/**
 * The entries that fit what is typed after `@`, best first: those whose name
 * starts with it, then those whose name holds it, then those whose path does,
 * each shallower and shorter first. Nothing typed offers the top of the folder.
 */
export function rankPaths(
  entries: readonly FolderEntry[],
  query: string,
  limit = FOUND_SHOWN,
): FolderEntry[] {
  const typed = query.toLowerCase();
  const scored: { entry: FolderEntry; score: number; depth: number }[] = [];
  for (const entry of entries) {
    const path = entry.path.toLowerCase();
    const name = path.slice(path.lastIndexOf("/") + 1);
    const score = name.startsWith(typed)
      ? 0
      : name.includes(typed)
        ? 1
        : path.includes(typed)
          ? 2
          : 3;
    if (score < 3) scored.push({ entry, score, depth: entry.path.split("/").length });
  }
  return scored
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.depth - b.depth ||
        a.entry.path.length - b.entry.path.length ||
        a.entry.path.localeCompare(b.entry.path),
    )
    .slice(0, limit)
    .map(({ entry }) => entry);
}

/** One folder's names, read until `take` says it has enough; a folder
 * inside it that can't be read is left out, as a file browser leaves it. */
const eachIn = (path: string, take: (item: Dirent) => boolean) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => opendir(path), catch: (error) => rootFailure(path, error) }),
    (folder) =>
      Effect.gen(function* () {
        for (;;) {
          const item = yield* Effect.tryPromise({
            try: () => folder.read(),
            catch: (error) => rootFailure(path, error),
          });
          if (!item) return false;
          if (take(item)) return true;
        }
      }),
    (folder) => Effect.ignore(Effect.tryPromise(() => folder.close())),
  );

/** The folder's tree, a level at a time, without hidden names and without
 * following links out of it, each entry offered as it is read: whether it
 * stopped at `bound`. */
const walked = (
  root: string,
  {
    kept,
    offer,
    bound,
  }: {
    kept: (path: string) => boolean;
    offer: (entry: FolderEntry) => void;
    bound: { names: number; ms: number };
  },
) =>
  Effect.gen(function* () {
    const until = (yield* Clock.currentTimeMillis) + bound.ms;
    let names = 0;
    let level = [""];
    while (level.length) {
      const next: string[] = [];
      for (const folder of level) {
        if ((yield* Clock.currentTimeMillis) > until) return true;
        const full = yield* eachIn(join(root, folder), (item) => {
          if (item.name.startsWith(".")) return false;
          const path = folder ? `${folder}/${item.name}` : item.name;
          if (!kept(path)) return false;
          names += 1;
          if (names > bound.names) return true;
          const isFolder = item.isDirectory();
          offer({ path, folder: isFolder });
          if (isFolder) next.push(path);
          return false;
        }).pipe(
          // Only the root's own failure is said: a folder under it is left out.
          Effect.catch((error) => (folder ? Effect.succeed(false) : Effect.fail(error))),
        );
        if (full) return true;
      }
      level = next;
    }
    return false;
  });

/** Why a folder can't be searched: the conversation's own folder says so, never an empty list. */
function rootFailure(root: string, error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const detail = { report: `${root}: ${failureAccount(error)}` };
  return code === "ENOENT" || code === "ENOTDIR"
    ? new FolderMissing(detail)
    : new FolderUnreadable(detail);
}
