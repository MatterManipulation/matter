/** One row of a folder Matter's chooser lists: a folder, a file, or a link,
 * by its full path as the computer that holds it writes it. A link is
 * listed and never followed further. */
export interface FolderEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "folder" | "file" | "link";
}

/** What Matter's chooser asks of one folder of a computer. */
export interface FolderAsk {
  /** The folder: absolute, from the home there, or `~`; its home when none. */
  readonly path?: string;
  /** Files beside the folders, as choosing a file asks. */
  readonly files: boolean;
  /** Names that start with a dot too. */
  readonly hidden: boolean;
  /** Only names that start so, whatever their case. */
  readonly prefix?: string;
  /** A file shows only with one of these endings, given without the dot. */
  readonly extensions?: readonly string[];
}

/**
 * One folder of a computer, as its server reads it: its full path, its
 * parent's (none at the top; on Windows a drive's is the list of drives,
 * `""`), the person's home there, the separator its paths use, and its
 * entries, folders first, each by its full path, so the page never joins one.
 * `stopped` says the list stopped short: past its count of names, or its
 * time.
 */
export interface FolderListing {
  readonly path: string;
  readonly parent: string | null;
  readonly home: string;
  readonly separator: "/" | "\\";
  readonly entries: readonly FolderEntry[];
  readonly stopped?: "many" | "slow";
}
