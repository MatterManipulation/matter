import { access, opendir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import * as Effect from "effect/Effect";
import { matterFailure } from "../sdk/coded-error.ts";
import type { FolderAsk, FolderEntry, FolderListing } from "../sdk/folders.ts";

class ListedFolderMissing extends matterFailure<ListedFolderMissing>()("FOLDER_MISSING", {
  message: "That folder isn't there.",
  guidance: "Go up, or type another path.",
}) {}
class ListedFolderUnreadable extends matterFailure<ListedFolderUnreadable>()("FOLDER_UNREADABLE", {
  message: "Matter can't read that folder.",
  guidance: "Choose another, or allow Matter to read it on that computer.",
}) {}

/** How much one ask lists at most: this many names, this many bytes of
 * them, in this long. A list stopped so says it (`stopped`). */
export const FOLDER_LIST_BOUND = { names: 1000, bytes: 256 * 1024, ms: 2000 } as const;

/** Where the list of a Windows computer's drives is: Up from a drive. */
const DRIVES = "";

/** The folder `asked` names on this computer: its home when none, `~` there
 * too, and a relative path from its home. */
function resolved(asked: string | undefined, platform: NodeJS.Platform, home: string): string {
  const path = platform === "win32" ? win32 : posix;
  if (asked === undefined || asked.trim() === "") return home;
  const typed = asked.trim();
  if (typed === "~") return home;
  if (typed.startsWith("~/") || typed.startsWith("~\\")) return path.join(home, typed.slice(2));
  return path.resolve(home, typed);
}

/** The drives a Windows computer has, as the list Up from a drive shows. */
async function drives(): Promise<FolderEntry[]> {
  const found: FolderEntry[] = [];
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const root = `${letter}:\\`;
    const there = await access(root).then(
      () => true,
      () => false,
    );
    if (there) found.push({ name: root, path: root, kind: "folder" });
  }
  return found;
}

const fits = (name: string, ask: FolderAsk) =>
  (ask.hidden || !name.startsWith(".")) &&
  (ask.prefix === undefined || name.toLowerCase().startsWith(ask.prefix.toLowerCase()));
const shownFile = (name: string, ask: FolderAsk) =>
  ask.files &&
  (!ask.extensions?.length ||
    ask.extensions.some((ending) => name.toLowerCase().endsWith(`.${ending.toLowerCase()}`)));

/**
 * One folder of this computer for Matter's chooser: the folders in it, and
 * its files when a file is asked, as `ask` narrows them, each by its full
 * path. It reads that folder alone, follows no link past the one it lists,
 * and stops at `FOLDER_LIST_BOUND`, saying so. A folder that isn't there or
 * can't be read fails coded.
 */
export const listFolder = Effect.fn("listFolder")(function* (
  ask: FolderAsk,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
) {
  const asked = ask.path;
  const path = platform === "win32" ? win32 : posix;
  const separator = platform === "win32" ? "\\" : "/";
  if (platform === "win32" && asked === DRIVES)
    return {
      path: DRIVES,
      parent: null,
      home,
      separator,
      entries: yield* Effect.promise(drives),
    } satisfies FolderListing;
  const folder = resolved(asked, platform, home);
  const kind = yield* Effect.tryPromise({
    try: () => stat(folder),
    catch: () => new ListedFolderMissing(),
  });
  if (!kind.isDirectory()) return yield* new ListedFolderMissing();
  const opened = yield* Effect.tryPromise({
    try: () => opendir(folder),
    catch: () => new ListedFolderUnreadable(),
  });
  const until = Date.now() + FOLDER_LIST_BOUND.ms;
  const entries: FolderEntry[] = [];
  let bytes = 0;
  let stopped: FolderListing["stopped"];
  yield* Effect.tryPromise({
    try: async () => {
      try {
        for await (const entry of opened) {
          // Each name read counts against the time, kept or not.
          if (Date.now() > until) {
            stopped = "slow";
            break;
          }
          if (!fits(entry.name, ask)) continue;
          const full = path.join(folder, entry.name);
          let row: FolderEntry | undefined;
          if (entry.isDirectory()) row = { name: entry.name, path: full, kind: "folder" };
          else if (entry.isSymbolicLink()) {
            // Read once, to show a link to a folder: never listed into.
            const target = await stat(full).catch(() => undefined);
            if (target?.isDirectory()) row = { name: entry.name, path: full, kind: "link" };
            else if (target?.isFile() && shownFile(entry.name, ask))
              row = { name: entry.name, path: full, kind: "file" };
          } else if (entry.isFile() && shownFile(entry.name, ask))
            row = { name: entry.name, path: full, kind: "file" };
          if (!row) continue;
          // What the answer carries: the name and its full path.
          bytes += Buffer.byteLength(row.name) + Buffer.byteLength(row.path);
          if (entries.length >= FOLDER_LIST_BOUND.names || bytes > FOLDER_LIST_BOUND.bytes) {
            stopped = "many";
            break;
          }
          entries.push(row);
        }
      } finally {
        await opened.close().catch(() => {});
      }
    },
    catch: () => new ListedFolderUnreadable(),
  });
  const parent = path.dirname(folder);
  const atTop = parent === folder;
  return {
    path: folder,
    parent: atTop ? (platform === "win32" ? DRIVES : null) : parent,
    home,
    separator,
    entries: entries.sort(
      (a, b) =>
        Number(a.kind === "file") - Number(b.kind === "file") ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    ),
    ...(stopped ? { stopped } : {}),
  } satisfies FolderListing;
});
