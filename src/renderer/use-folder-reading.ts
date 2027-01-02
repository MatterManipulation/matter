import { useEffect, useRef, useState } from "react";
import { type Problem, problemOf } from "../sdk/errors.ts";
import type { FolderEntry, FolderListing } from "../sdk/folders.ts";
import type { Choosing } from "./shell/chooser.ts";
import { nameOf } from "./shell/file-sheet.ts";

/** Whether a chooser lists files beside the folders. */
export const listsFiles = ({ ask }: Choosing): boolean => ask.kind !== "choose" || ask.files;

/** What a chooser is for, and on which computer. */
export function titleOf({ ask, connection }: Choosing): string {
  const named =
    ask.kind === "show"
      ? nameOf(ask.path)
      : (ask.title ??
        (ask.kind === "save" ? "Save a file" : `Choose a ${ask.files ? "file" : "folder"}`));
  return `${named} on ${connection.computer.name}`;
}

/**
 * The folder a chooser is in, as its computer's server reads it: what both of
 * Matter's choosers share, the desk's (`FolderChooser`) and the hand's
 * (`HandChooser`). It starts at the home there, or at a shown file's folder
 * with that file picked, and reads again where it is as `hidden` or the
 * `filter` change: the folder on screen, or with `follows` the one asked for
 * last, though it is still being read or failed. `onListed` hears each folder
 * read, by the path asked.
 */
export function useFolderReading(
  choosing: Choosing,
  onListed: (listing: FolderListing, asked: string | undefined) => void,
  { follows = false }: { follows?: boolean } = {},
) {
  const { connection, ask } = choosing;
  const files = listsFiles(choosing);
  /** The file shown in its folder, by its name. */
  const marked = ask.kind === "show" ? nameOf(ask.path) : undefined;
  const [filter, setFilter] = useState("");
  const [hidden, setHidden] = useState(() => marked?.startsWith(".") ?? false);
  /** The folder on screen, and the ask it answered. */
  const [shown, setShown] = useState<{ ask: number; listing: FolderListing } | null>(null);
  const listing = shown?.listing ?? null;
  /** A file, or a link to a folder, the person pressed. */
  const [picked, setPicked] = useState<FolderEntry | null>(null);
  const [problem, setProblem] = useState<Problem>();
  /** The latest ask: an answer to an earlier one is dropped. Drawn from
   * too, so Choose goes the moment another folder is asked. */
  const asked = useRef(0);
  const [latest, setLatest] = useState<{ ask: number; path: string | undefined }>({
    ask: 0,
    path: undefined,
  });
  /** Lists the folder at `path` (`at`, where that is not how it is written),
   * marking the entry named `mark` in it. */
  const list = async (path: string | undefined, mark?: string, at = path) => {
    asked.current += 1;
    const mine = asked.current;
    setLatest({ ask: mine, path: at });
    setProblem(undefined);
    try {
      const listed = await connection.matter.folders.list({
        ...(path === undefined ? {} : { path }),
        files,
        hidden,
        ...(filter ? { prefix: filter } : {}),
        ...(ask.kind !== "show" && ask.extensions ? { extensions: ask.extensions } : {}),
      });
      if (mine !== asked.current) return;
      setShown({ ask: mine, listing: listed });
      setPicked(listed.entries.find((entry) => entry.name === mark) ?? null);
      onListed(listed, path);
    } catch (cause) {
      if (mine === asked.current) setProblem(problemOf(cause));
    }
  };
  // Its home to start, or a shown file's folder: its path and `/..`, which
  // that computer resolves by its own system's rules (`listFolder`); again
  // as the switch or the filter change, where it is.
  const current = shown !== null && shown.ask === latest.ask;
  const at = (follows && !current ? latest.path : undefined) ?? listing?.path;
  /** The path `go` asked for as it emptied the filter, whose change lists it. */
  const going = useRef<string | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: lists again only for what narrows it
  useEffect(() => {
    const path = going.current ?? at;
    going.current = undefined;
    if (path !== undefined || ask.kind !== "show") return void list(path);
    void list(`${ask.path}/..`, marked, ask.path.slice(0, -nameOf(ask.path).length - 1));
  }, [hidden, filter]);
  return {
    listing,
    shown,
    /** Whether what shows answers the last ask: not while a folder is being
     * read, nor after reading one failed (that ask is the last, and what
     * shows answered one before it). */
    current,
    latest,
    /** The number the next ask will have. */
    nextAsk: () => asked.current + 1,
    /** Tells, later, whether the folder asked for last is still the last. */
    still: () => {
      const then = asked.current;
      return () => then === asked.current;
    },
    problem,
    setProblem,
    picked,
    setPicked,
    filter,
    setFilter,
    hidden,
    setHidden,
    list,
    /** Lists the folder at `path` whole, whatever narrowed the one before. */
    go: (path: string | undefined) => {
      if (!filter) return void list(path);
      going.current = path;
      setFilter("");
    },
  };
}
