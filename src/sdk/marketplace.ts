import { QUARK_FILE, QUARK_SOURCE } from "./build/source-manifest.ts";
import type { QuarkSummary } from "./desktop.ts";
import type { Problem } from "./errors.ts";
import { MARKETPLACE_FILE, validRepositoryFolder } from "./marketplace-rules.ts";

const OFFICIAL_OWNER = "MatterManipulation";

const OFFICIAL_REPOSITORY = "quarks";

/** The Git URL of one of Matter's own repositories on GitHub, by its name. */
export const officialRepositoryUrl = (name: string) =>
  `https://github.com/${OFFICIAL_OWNER}/${name}.git`;

/** Matter's own marketplace, which every Matter lists first, by its own name,
 * and the website shows: a GitHub repository, by its owner and name, and its
 * Git URL. */
export const OFFICIAL_MARKETPLACE = {
  name: "Matter",
  owner: OFFICIAL_OWNER,
  repository: OFFICIAL_REPOSITORY,
  url: officialRepositoryUrl(OFFICIAL_REPOSITORY),
} as const;

/** A repository's name as GitHub takes one: at most 100 ASCII letters,
 * digits, `.`, `-` and `_` (GitHub Docs, "Creating a new repository"). */
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

const OFFICIAL_URL = /^https:\/\/github\.com\/MatterManipulation\/([A-Za-z0-9._-]{1,100})\.git$/;

/** The name of one of Matter's own repositories, when `url` is its Git URL
 * written exactly as `officialRepositoryUrl` writes it: Matter's site serves
 * these, its marketplace and each repository that marketplace lists, so
 * Matter's own marketplace may list no other. None for any other URL. */
export function officialRepository(url: string): string | undefined {
  const name = OFFICIAL_URL.exec(url)?.[1];
  return name === undefined || name === "." || name === ".." ? undefined : name;
}

/** Schemes Git reaches a host by. */
const SCHEMES = new Set(["https:", "http:", "git:", "ssh:", "git+ssh:", "ssh+git:"]);

/** The repository of Matter's own that `url` names under any spelling Git
 * takes for it, as `user@github.com:owner/name`, or a URL of any scheme Git
 * uses, with any case of host or owner, a port, a trailing slash or no
 * `.git`; with `canonical`, the one spelling Matter reaches it by
 * (`officialRepositoryUrl`). None for any other repository or a path. */
export function officialSpelling(url: string): { name: string; canonical: string } | undefined {
  const scp = url.includes("://") ? undefined : /^[^@/:]+@([^:/]+):(.+)$/.exec(url);
  let host: string;
  let path: string;
  if (scp) [, host = "", path = ""] = scp;
  else {
    if (!URL.canParse(url)) return undefined;
    const parsed = new URL(url);
    if (!SCHEMES.has(parsed.protocol)) return undefined;
    host = parsed.hostname;
    path = parsed.pathname;
  }
  if (!["github.com", "www.github.com"].includes(host.toLowerCase())) return undefined;
  const parts = path
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .split("/");
  const [owner = "", name = ""] = parts;
  if (parts.length !== 2 || owner.toLowerCase() !== OFFICIAL_OWNER.toLowerCase()) return undefined;
  if (!NAME.test(name) || name === "." || name === "..") return undefined;
  return { name, canonical: officialRepositoryUrl(name.toLowerCase()) };
}

/** A marketplace as Matter lists it: what reading it found, or that it is
 * being read, or why it couldn't be. */
export interface MarketplaceView {
  url: string;
  /** The branch or tag it follows, when the person named one. */
  ref?: string;
  official: boolean;
  /** Matter's own is "Matter"; any other is named by its creator, in its
   * `marketplace.json`, and has no name until it is read and found to have one. */
  name?: string;
  description?: string;
  /** Its icon, as a data URL. */
  icon?: string;
  /** Why its `marketplace.json` couldn't be read; it is listed regardless. */
  problem?: string;
  /** Not read yet, being read, read (an empty repository has no commit), or
   * why it couldn't be. */
  read:
    | { state: "unread" }
    | { state: "reading" }
    | { state: "read"; commit?: string; quarks: MarketplaceQuarkView[] }
    | { state: "failed"; problem: Problem };
}

/** Every marketplace, Matter's own first; `problem` when the person's list
 * itself can't be read. */
export interface MarketplacesSnapshot {
  marketplaces: MarketplaceView[];
  problem?: Problem;
}

/** Where a listed quark is: a folder of the marketplace, absent when the
 * repository is the quark; or, in a list, `url`, the repository it names,
 * whose root is the quark unless its pin names a `folder`. */
interface ListedPlace {
  folder?: string;
  url?: string;
}

/** A quark in a marketplace, with Git's ID of its folder at the commit read.
 * Whether it is installed comes from the installed quarks, never from here.
 * A problem keeps its place; `code` says which, where it has one. */
export type MarketplaceQuarkView =
  | (ListedPlace & {
      tree: string;
      /** For a list's entry, the commit its repository was read at; any
       * other is at the marketplace's. */
      commit?: string;
      /** A list's entry pinned to that commit: it installs that commit, and
       * no branch moves it. */
      pinned?: true;
      quark: QuarkSummary;
      readme: boolean;
      screenshots: number;
    })
  | (ListedPlace & { problem: string; code?: string });

/** Where a listed quark installs from: its folder of the marketplace, on the
 * branch the marketplace follows; or, for a list's entry, the repository it
 * names, at the commit its pin names (in its `folder`, when the pin names
 * one, carrying `list` so updates follow that list's pin), or on its default
 * branch. */
export function listedSource(
  marketplace: { url: string; ref?: string },
  entry: ListedPlace & { pinned?: true; commit?: string },
): { url: string; ref?: string; path?: string; list?: { url: string; ref?: string } } {
  if (entry.url !== undefined) {
    const pinned = Boolean(entry.pinned && entry.commit);
    const list = pinned
      ? { url: marketplace.url, ...(marketplace.ref === undefined ? {} : { ref: marketplace.ref }) }
      : undefined;
    return {
      url: entry.url,
      ...(pinned && entry.commit ? { ref: entry.commit } : {}),
      ...(entry.folder === undefined ? {} : { path: entry.folder }),
      ...(list === undefined ? {} : { list }),
    };
  }
  return {
    url: marketplace.url,
    ...(marketplace.ref === undefined ? {} : { ref: marketplace.ref }),
    ...(entry.folder === undefined ? {} : { path: entry.folder }),
  };
}

/** Whether two sources name one place: a repository and a folder in it,
 * whatever the branch. */
export const samePlace = (a: { url: string; path?: string }, b: { url: string; path?: string }) =>
  a.url === b.url && a.path === b.path;

/** A quark's page: its README with declared allowed actions appended, and screenshots as data URLs. */
export interface MarketplacePage {
  readme?: string;
  screenshots: string[];
}

/** A quark's page, beside its quark.json. */
const QUARK_README = "README.md";

/** A quark's pictures, shown in name order. */
const QUARK_SCREENSHOTS = "screenshots";

const SCREENSHOT = /\.(png|jpe?g|webp)$/i;

/** The most a marketplace's files may be. A quark.json past its bound is a
 * problem shown on its entry; anything optional past its bound shows nothing. */
export const MARKETPLACE_LIMITS = {
  textBytes: 64 * 1024,
  /** Repositories a list names: each is one more read, and the site asks
   * GitHub for every one in one query. */
  listed: 100,
  iconBytes: 32 * 1024,
  readmeBytes: 256 * 1024,
  screenshotBytes: 2 * 1024 * 1024,
  screenshots: 8,
} as const;

/** One entry of a repository's tree at a commit. Only a file is read: a link
 * could point anywhere, and a submodule is another repository. */
export interface TreeEntry {
  /** From the repository's root, `/`-separated. */
  path: string;
  kind: "file" | "link" | "submodule";
  size: number;
}

/** Where one quark's files are. `folder` is absent when the repository is the quark. */
export interface QuarkFiles {
  folder?: string;
  manifest: string;
  icon?: string;
  readme?: string;
  screenshots: string[];
}

/** A quark.json that can't be read as a quark's, with why; `folder` is
 * absent when it is the repository's own. */
interface QuarkSlotProblem {
  folder?: string;
  problem: string;
}

export interface MarketplaceLayout {
  manifest?: string;
  icon?: string;
  quarks: (QuarkFiles | QuarkSlotProblem)[];
}

/** What a marketplace's tree holds: a quark.json at the root makes the
 * repository one quark; otherwise each top-level folder with a quark.json is
 * one, and other folders are no quark (tooling, a kit). */
export function marketplaceLayout(entries: readonly TreeEntry[]): MarketplaceLayout {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const file = (path: string, bound: number) => {
    const entry = byPath.get(path);
    return entry?.kind === "file" && entry.size <= bound ? path : undefined;
  };
  const root = rootFiles(file);
  if (byPath.has(QUARK_FILE)) {
    const quark = quarkFiles(undefined, byPath, file);
    return { ...root, quarks: [quark] };
  }
  const folders = [
    ...new Set(
      entries
        .map((entry) => entry.path.split("/"))
        .filter((parts) => parts.length === 2 && parts[1] === QUARK_FILE)
        .map((parts) => parts[0] as string),
    ),
  ].sort();
  return { ...root, quarks: folders.map((folder) => quarkFiles(folder, byPath, file)) };
}

type FileAt = (path: string, bound: number) => string | undefined;

function rootFiles(file: FileAt): Omit<MarketplaceLayout, "quarks"> {
  const manifest = file(MARKETPLACE_FILE, MARKETPLACE_LIMITS.textBytes);
  const icon = file(QUARK_SOURCE.icon, MARKETPLACE_LIMITS.iconBytes);
  return { ...(manifest ? { manifest } : {}), ...(icon ? { icon } : {}) };
}

function quarkFiles(
  folder: string | undefined,
  byPath: ReadonlyMap<string, TreeEntry>,
  file: FileAt,
): QuarkFiles | QuarkSlotProblem {
  const at = (name: string) => (folder === undefined ? name : `${folder}/${name}`);
  const slot = folder === undefined ? {} : { folder };
  const manifest = byPath.get(at(QUARK_FILE));
  if (folder !== undefined && !validRepositoryFolder(folder))
    return {
      folder,
      problem: `The folder ${folder} can't be installed: name it with letters, digits, ".", "_" and "-" only`,
    };
  if (manifest?.kind !== "file")
    return { ...slot, problem: `${QUARK_FILE} is a link or a submodule, not a file` };
  if (manifest.size > MARKETPLACE_LIMITS.textBytes)
    return {
      ...slot,
      problem: `${QUARK_FILE} is larger than ${MARKETPLACE_LIMITS.textBytes / 1024} KB`,
    };
  const icon = file(at(QUARK_SOURCE.icon), MARKETPLACE_LIMITS.iconBytes);
  const readme = file(at(QUARK_README), MARKETPLACE_LIMITS.readmeBytes);
  const shots = `${at(QUARK_SCREENSHOTS)}/`;
  const screenshots = [...byPath.values()]
    .filter(
      (entry) =>
        entry.path.startsWith(shots) &&
        !entry.path.slice(shots.length).includes("/") &&
        SCREENSHOT.test(entry.path) &&
        file(entry.path, MARKETPLACE_LIMITS.screenshotBytes),
    )
    .map((entry) => entry.path)
    .sort()
    .slice(0, MARKETPLACE_LIMITS.screenshots);
  return {
    ...slot,
    manifest: manifest.path,
    ...(icon ? { icon } : {}),
    ...(readme ? { readme } : {}),
    screenshots,
  };
}

/** Reads a text that should be JSON of a schema's shape, or says why it isn't. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; problem: string };
