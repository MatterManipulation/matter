import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebStream } from "node:stream/web";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { HomeFileUnreadable, Unsaved } from "../home/file.ts";
import type { HomeFiles } from "../home/home-files.ts";
import { loadListingFloor, saveListingFloor } from "../home/listing-floor.ts";
import type { GitQuarkSource } from "../home/registry.ts";
import { type Coded, isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { removeTree, replace } from "../sdk/files.ts";
import { newerKitRefusal } from "../sdk/kit-version.ts";
import { MARKETPLACE_LIMITS, officialRepository, type TreeEntry } from "../sdk/marketplace.ts";
import {
  ARCHIVE_MAX_BYTES,
  LISTING_MAX_BYTES,
  LISTING_PATH,
  type ListedPin,
  type Listing,
  marketplaceArchivePath,
} from "../sdk/marketplace-site.ts";
import type { GitSourceInput } from "../sdk/quark-installs.ts";
import { tryPromiseToEnd } from "../settled-promise.ts";
import { sharedRuns } from "../shared-runs.ts";
import type { SiteFetch } from "../updates/site.ts";
import {
  DiskFailed,
  diskFailed,
  EntryNeedsNewerMatter,
  MarketplaceNeedsNewerMatter,
} from "./failures.ts";
import { kept } from "./git-transport.ts";
import { readListing } from "./official-listing.ts";
import {
  eachEntry,
  fetchedQuark,
  notPlainFile,
  type QuarkFilesFailure,
  type QuarkTar,
  type TarEntry,
  temporary,
} from "./quark-files.ts";
import type { Snapshot, Transport } from "./repositories.ts";
import type { ResolvedRef } from "./sources.ts";

/** Matter's site, as the official marketplace is reached through it: its
 * address, and a fetch from it. */
export interface Site {
  address: string;
  fetch: SiteFetch;
}

/** The most Matter reads of an archive unpacked. */
const ARCHIVE_LIMITS = {
  unpacked: 1024 * 1024 * 1024,
  entries: 100_000,
  /** What of one commit's files is held in memory for the reads of its page. */
  held: 64 * 1024 * 1024,
};
/** How long the listing may take to arrive, and an archive. */
const LISTING_MS = 20_000;
const ARCHIVE_MS = 120_000;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Failures of reaching Matter's marketplace through Matter's site, each
 * already in the person's words. */
const SITE_FAILURES: ReadonlySet<string> = new Set([
  "SITE_UNREACHABLE",
  "SITE_FAILED",
  "SITE_REF_UNAVAILABLE",
  "QUARK_ARCHIVE_MISMATCH",
  "SITE_REPOSITORY_UNKNOWN",
  "MARKETPLACE_UNTRUSTED",
  "MARKETPLACE_KEY_NOT_SET",
  "MARKETPLACE_NEEDS_NEWER_MATTER",
  "MARKETPLACE_ENTRY_NEWER",
  "MARKETPLACE_LISTING_OLDER",
  "MARKETPLACE_UNLISTED",
]);

export const isSiteFailure = (code: string | undefined) =>
  code !== undefined && SITE_FAILURES.has(code);

/** Every way reading Matter's marketplace through its site fails. */
export type SiteFailure =
  | Coded<
      | "SITE_UNREACHABLE"
      | "SITE_FAILED"
      | "SITE_REF_UNAVAILABLE"
      | "QUARK_ARCHIVE_MISMATCH"
      | "SITE_REPOSITORY_UNKNOWN"
      | "MARKETPLACE_CHANGED"
      | "MARKETPLACE_UNTRUSTED"
      | "MARKETPLACE_KEY_NOT_SET"
      | "MARKETPLACE_NEEDS_NEWER_MATTER"
      | "MARKETPLACE_ENTRY_NEWER"
      | "MARKETPLACE_LISTING_OLDER"
      | "QUARK_MANIFEST_INVALID"
      | "QUARK_NEEDS_NEWER_MATTER"
    >
  | DiskFailed
  | QuarkFilesFailure
  | HomeFileUnreadable
  | Unsaved;

class SiteUnreachable extends matterFailure<SiteUnreachable>()("SITE_UNREACHABLE", {
  fields: { report: Schema.String },
  message: "Matter's site can't be reached",
  guidance: "Check your connection, then try again.",
}) {}
const unreachable = (report: string) => new SiteUnreachable({ report });

class SiteFailed extends matterFailure<SiteFailed>()("SITE_FAILED", {
  fields: { report: Schema.String },
  message: "Matter's site couldn't send its quarks",
  guidance: "Try again later.",
}) {}
const failed = (report: string) => new SiteFailed({ report });

const isSiteFailed = (error: unknown): error is SiteFailed => error instanceof SiteFailed;

class MarketplaceChanged extends matterFailure<MarketplaceChanged>()("MARKETPLACE_CHANGED", {
  message: "Matter's marketplace changed while it was read",
  guidance: "Reload the marketplace, then try again.",
}) {}
const changed = () => new MarketplaceChanged();

class ArchiveMismatch extends matterFailure<ArchiveMismatch>()("QUARK_ARCHIVE_MISMATCH", {
  fields: { report: Schema.String },
  message: "The download doesn't match what the marketplace lists",
  guidance: "Try again later.",
}) {}
const isMismatch = (error: unknown): error is ArchiveMismatch => error instanceof ArchiveMismatch;

/** No key is compiled into this Matter to check the listing with: nothing of
 * the official marketplace is read, installed or updated. */
class ListingKeyNotSet extends matterFailure<ListingKeyNotSet>()("MARKETPLACE_KEY_NOT_SET", {
  message: "Matter's marketplace can't be read: its signing key isn't set in this Matter",
  guidance: "Your installed quarks keep running. A later Matter sets the key.",
}) {}

/** A listing whose signatures don't check: refused whole. */
class ListingUntrusted extends matterFailure<ListingUntrusted>()("MARKETPLACE_UNTRUSTED", {
  fields: { report: Schema.String },
  message: "Matter's marketplace sent a listing it can't trust",
  guidance: "Your installed quarks keep running. Try again later.",
}) {}

/** A verified listing signed before the newest one this Matter accepted:
 * served again by whoever holds the site, it would take quarks back. */
class ListingOlder extends matterFailure<ListingOlder>()("MARKETPLACE_LISTING_OLDER", {
  fields: { issued: Schema.Number, newest: Schema.Number },
  message: "Matter's marketplace sent an older listing than the one this Matter last read",
  guidance: "Your installed quarks keep running.",
  agentGuidance: ({ issued, newest }) =>
    `The listing was issued at ${issued}, and this Matter has accepted one issued at ${newest}: it is refused, and nothing in it is offered or installed.`,
}) {}

/** A repository the listing doesn't list. */
class SiteRepositoryUnknown extends matterFailure<SiteRepositoryUnknown>()(
  "SITE_REPOSITORY_UNKNOWN",
  {
    fields: { url: Schema.String },
    message: "Matter's marketplace doesn't list this repository",
    guidance: "Install one of the quarks it lists.",
    agentGuidance: ({ url }) =>
      `Matter's own repositories install only as its marketplace lists them, and it lists no ${url}.`,
  },
) {}

class SiteRefUnavailable extends matterFailure<SiteRefUnavailable>()("SITE_REF_UNAVAILABLE", {
  fields: { ref: Schema.String },
  message: ({ ref }) => `Matter's marketplace doesn't offer ${ref}`,
  agentGuidance:
    "Matter's marketplace offers the commit it lists for each quark and nothing else: install from it without naming a branch, tag or commit.",
}) {}

class NoMarketplaceFolder extends matterFailure<NoMarketplaceFolder>()("QUARK_MANIFEST_INVALID", {
  fields: { path: Schema.optionalKey(Schema.String) },
  message: "The quark's folder isn't in Matter's marketplace.",
  guidance: "Ask your agent to check the quark's files.",
  agentGuidance: ({ path }) =>
    `Install one of the quarks its marketplace lists, from its repository's root.\nMatter's marketplace has no folder ${path}`,
}) {}

/** The listing's pin of `url`, which the reader took only as one of
 * Matter's repositories under its own name; an entry this Matter can't
 * read, or none. */
const pinOf = (
  listing: Listing,
  url: string,
): { pin: ListedPin } | { unreadable: true } | undefined => {
  // One repository whatever the letter case its name is written in, as GitHub's are.
  const named = officialRepository(url)?.toLowerCase();
  for (const entry of listing.quarks) {
    if (entry.ok && entry.pin.repository.toLowerCase() === named) return { pin: entry.pin };
    if (!entry.ok && entry.url === url) return { unreadable: true as const };
  }
  return undefined;
};

/** The pin of `url` the listing says, or why there is none. */
const listedPin = (listing: Listing, url: string) => {
  const found = pinOf(listing, url);
  if (found && "pin" in found) return Effect.succeed(found.pin);
  return Effect.fail(
    found ? new EntryNeedsNewerMatter({ url }) : new SiteRepositoryUnknown({ url }),
  );
};

/** A commit's entries, and the bytes of the files at most three levels down
 * no larger than a screenshot may be, where a quark's page reads: its
 * quark.json, icon, README and screenshots. */
interface Listed {
  entries: TreeEntry[];
  held: Map<string, Buffer>;
}

/** What one archive must be: its size and sha256, as the listing says them,
 * when it lists that commit; and always the tree it must unpack to. */
interface Expected {
  tree: string;
  archive?: ListedPin["archive"];
}

/**
 * Matter's own repositories, reached through Matter's site with no Git. The
 * listing (`LISTING_PATH`), signed by a key of `keys`, says each listed
 * repository's pinned commit, its tree and its archive's size and sha256,
 * and what its tile shows: reading the marketplace and checking for updates
 * cost that one request, which every read meanwhile shares. An archive is
 * downloaded only for a quark's page, an install or an update, and is kept
 * only once its size, its sha256 and the tree it unpacks to are the
 * listing's, so every later read of it reads checked bytes. Matter keeps the
 * archive last asked for of each repository under
 * `<home>/cache/archives/<url's hash>/`; everything in one repository's
 * copy takes one lane, so a replaced archive never meets a read.
 */
export const makeSiteTransport = (
  home: string,
  site: Site,
  keys: ReadonlyMap<string, string>,
  files?: HomeFiles["Service"],
) =>
  Effect.gen(function* () {
    /** A request to the site, bounded with what reads its answer by
     * `deadlineMs`; every way it fails is coded. */
    const request: SiteRequest = (path, deadlineMs, read) =>
      Effect.gen(function* () {
        const answered = yield* site
          .fetch(`${site.address}${path}`, {})
          .pipe(Effect.mapError(({ cause }) => unreachable(`${path}: ${problemText(cause)}`)));
        if (!answered.ok) return yield* Effect.fail(failed(`${path} answered ${answered.status}`));
        return yield* read(answered);
      }).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(deadlineMs),
          orElse: () =>
            Effect.fail(unreachable(`${path}: no answer within ${deadlineMs / 1000} s`)),
        }),
      );

    /** The listing as the site sends it now, once its signatures check. With
     * no key set, nothing is asked. */
    const readNow: Effect.Effect<Listing, ListingFailure> = Effect.gen(function* () {
      if (!keys.size) return yield* Effect.fail(new ListingKeyNotSet());
      const text = yield* request(LISTING_PATH, LISTING_MS, (response) =>
        bounded(response, LISTING_MAX_BYTES).pipe(
          Effect.mapError((error) =>
            failed(`${LISTING_PATH} couldn't be read: ${problemText(error.cause)}`),
          ),
        ),
      );
      const read = readListing(text, keys, site.address);
      if (read.ok) {
        // Never older than the newest accepted, whatever the clock says.
        const newest = yield* loadListingFloor(home, files);
        if (newest !== undefined && read.listing.issued < newest)
          return yield* Effect.fail(new ListingOlder({ issued: read.listing.issued, newest }));
        if (newest === undefined || read.listing.issued > newest)
          yield* saveListingFloor(home, read.listing.issued, files);
        return read.listing;
      }
      if (read.kind === "untrusted")
        return yield* Effect.fail(new ListingUntrusted({ report: read.report }));
      if (read.kind === "newer")
        return yield* Effect.fail(new MarketplaceNeedsNewerMatter({ report: read.report }));
      if (read.kind === "keyless") return yield* Effect.fail(new ListingKeyNotSet());
      return yield* Effect.fail(failed(`${LISTING_PATH} doesn't fit: ${read.report}`));
    });
    /** The listing last read, for the reads of the commits it pins. */
    const last = yield* Ref.make<Listing | undefined>(undefined);
    /** The listing, one request shared by every caller while it runs: a
     * marketplace's read and an update check ask it together. One caller
     * giving up ends only its own wait. */
    const asking = yield* sharedRuns(yield* FiberMap.make<"listing", Listing, ListingFailure>());
    const listing = asking(
      "listing",
      Effect.tap(readNow, (read) => Ref.set(last, read)),
    );
    /** The pin of `url` at `commit`: the last listing's when it pins that
     * commit, else the listing now's, which must. */
    const pinAt = (url: string, commit: string) =>
      Effect.gen(function* () {
        const known = yield* Ref.get(last);
        const found = known && pinOf(known, url);
        if (found && "pin" in found && found.pin.commit === commit) return found.pin;
        const pin = yield* listedPin(yield* listing, url);
        if (pin.commit !== commit) return yield* Effect.fail(changed());
        return pin;
      });

    const copies = yield* Ref.make<ReadonlyMap<string, Copy>>(new Map());
    /** The copy of one repository, made as it is first asked for. */
    const copyOf = (url: string) =>
      Ref.modify(copies, (known) => {
        const found = known.get(url);
        if (found) return [found, known];
        const made = makeCopy(home, url, request);
        return [made, new Map(known).set(url, made)];
      });

    const snapshotOf = (copy: Copy, pin: ListedPin): Snapshot => {
      const expected = { tree: pin.tree, archive: pin.archive };
      return {
        commit: pin.commit,
        entries: Effect.map(copy.listed(pin.commit, expected), ({ entries }) => entries),
        read: (path, maxBytes) =>
          Effect.gen(function* () {
            const { held } = yield* copy.listed(pin.commit, expected);
            const found =
              held.get(path) ?? (yield* copy.readFile(pin.commit, expected, path, maxBytes));
            if (!found)
              return yield* Effect.fail(failed(`${path} isn't in the archive of ${pin.commit}`));
            if (found.length > maxBytes)
              return yield* Effect.fail(failed(`${path} is larger than ${maxBytes} bytes`));
            return found;
          }),
        tree: (path) => Effect.succeed(path === undefined ? pin.tree : undefined),
        folders: Effect.sync(() => new Map<string, string>()),
        listed: { kit: pin.kit, version: pin.summary.version, title: pin.summary.title },
      };
    };

    const transport: Transport = {
      // The listing's pin, which a quark installed from it follows; a commit
      // names itself, pinned, with no update and no request, as Git resolves
      // one. Any other ref is refused: the listing names no branch.
      resolve: ({ url, ref }) =>
        Effect.gen(function* () {
          if (ref !== undefined && COMMIT.test(ref))
            return { ref, commit: ref, pinned: true } satisfies ResolvedRef;
          if (ref !== undefined) return yield* Effect.fail(new SiteRefUnavailable({ ref }));
          const pin = yield* listedPin(yield* listing, url);
          return { commit: pin.commit, pinned: false } satisfies ResolvedRef;
        }),
      isEmpty: () => Effect.succeed(false),
      at: ({ url }, resolved) =>
        Effect.gen(function* () {
          const pin = yield* pinAt(url, resolved.commit);
          return snapshotOf(yield* copyOf(url), pin);
        }),
      // Only the commit the listing pins installs, and only once its archive
      // is the listing's; one for a newer kit fetches nothing.
      fetchQuark: (source: GitSourceInput, resolved) =>
        Effect.gen(function* () {
          if (source.path !== undefined)
            return yield* Effect.fail(new NoMarketplaceFolder({ path: source.path }));
          const pin = yield* listedPin(yield* listing, source.url);
          if (pin.commit !== resolved.commit)
            return yield* Effect.fail(
              resolved.pinned ? new SiteRefUnavailable({ ref: resolved.commit }) : changed(),
            );
          const newer = newerKitRefusal({ kit: pin.kit });
          if (newer) return yield* Effect.fail(newer);
          const copy = yield* copyOf(source.url);
          return yield* copy.quarkAt(pin.commit, { tree: pin.tree, archive: pin.archive });
        }),
      // What the person installed and Matter checked then: its tree, and the
      // listing's size and sha256 while it still pins that commit.
      fetchInstalled: (source: GitQuarkSource) =>
        Effect.gen(function* () {
          if (source.path !== undefined)
            return yield* Effect.fail(new NoMarketplaceFolder({ path: source.path }));
          const known = yield* Ref.get(last);
          const found = known && pinOf(known, source.url);
          const archive =
            found && "pin" in found && found.pin.commit === source.commit
              ? found.pin.archive
              : undefined;
          const copy = yield* copyOf(source.url);
          return yield* copy.quarkAt(source.commit, {
            tree: source.tree,
            ...(archive ? { archive } : {}),
          });
        }),
      // Matter keeps no copy that could hold an older quark's files.
      copyTree: () => Effect.succeed(undefined),
      forget: (url) => Effect.flatMap(copyOf(url), (copy) => copy.forget),
    };
    return {
      transport,
      listing,
      /** A pinned commit of the listing just read, as a quark's tile and page
       * read it: from that pin alone, never through Git. */
      snapshot: (pin: ListedPin) => Effect.map(copyOf(pin.url), (copy) => snapshotOf(copy, pin)),
    };
  });

type SiteRequest = <A, E>(
  path: string,
  deadlineMs: number,
  read: (response: Response) => Effect.Effect<A, E>,
) => Effect.Effect<A, E | SiteUnreachable | SiteFailed>;

type ListingFailure =
  | SiteUnreachable
  | SiteFailed
  | ListingKeyNotSet
  | ListingUntrusted
  | ListingOlder
  | MarketplaceNeedsNewerMatter
  | HomeFileUnreadable
  | Unsaved;

type Copy = ReturnType<typeof makeCopy>;

/** One repository's archives: the one last asked for, kept checked. */
const makeCopy = (home: string, url: string, request: SiteRequest) => {
  /** The listing of the newest commit read, which only its lane writes. */
  const listing = Ref.makeUnsafe(Option.none<{ commit: string; listed: Listed }>());
  const inLane = Semaphore.makeUnsafe(1).withPermit;
  // A folder of its own: what is kept here was checked, which no other
  // copy under the cache promises.
  const folder = join(
    home,
    "cache",
    "archives",
    createHash("sha256").update(url).digest("hex").slice(0, 32),
  );
  const name = officialRepository(url);

  /** Downloads `commit`'s archive to a temp part, runs `verify(part)` (which
   * unpacks and checks `expected.tree`), moves `part` into place as the kept
   * archive, and prunes older archives in `folder`. In the copy's lane. */
  const downloadAndKeep = <A, E, R>(
    commit: string,
    expected: Expected,
    verify: (part: string) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const file = join(folder, `${commit}.tar.gz`);
      // The listing's own address for it, which its reader checked is the
      // site's; an installed commit it no longer lists, by its own path.
      if (name === undefined) return yield* Effect.fail(failed(`${url} isn't Matter's`));
      const path = expected.archive
        ? new URL(expected.archive.url).pathname
        : marketplaceArchivePath(name, commit);
      yield* Effect.promise(() => mkdir(folder, { recursive: true }));
      const part = `${file}.part-${randomUUID()}`;
      const verified = yield* request(path, ARCHIVE_MS, (response) =>
        download(response, commit, part, expected.archive),
      ).pipe(
        Effect.andThen(verify(part)),
        Effect.tap(() => replace(part, file).pipe(Effect.catch(({ cause }) => Effect.die(cause)))),
        // A download cut short, or refused, leaves no part behind.
        Effect.onExit(() => Effect.promise(() => rm(part, { force: true }))),
      );
      // Only the archive just read is kept for this URL.
      for (const each of yield* Effect.promise(() => readdir(folder)))
        if (each !== `${commit}.tar.gz`)
          yield* removeTree(join(folder, each)).pipe(
            Effect.catch(({ cause }) => Effect.die(cause)),
          );
      return { file, verified };
    });

  /** The archive of `commit` in the copy, downloaded and checked unless it
   * is there. In the copy's lane. */
  const archive = (commit: string, expected: Expected) =>
    Effect.gen(function* () {
      const file = join(folder, `${commit}.tar.gz`);
      if (yield* kept(file)) return file;
      const { file: saved } = yield* downloadAndKeep(commit, expected, (part) =>
        Effect.scoped(checkTree(part, commit, expected.tree)),
      );
      return saved;
    });

  /** Runs `read` on a kept archive `file`: one it can't read, damaged or not
   * what was listed, goes, so the next try downloads it again. One cut short,
   * by its caller or its deadline, stays for the next reader. */
  const readingKept = <A, E, R>(file: string, read: (archive: string) => Effect.Effect<A, E, R>) =>
    read(file).pipe(
      Effect.onError((cause) =>
        cause.reasons.some(
          (reason) =>
            Cause.isDieReason(reason) ||
            (Cause.isFailReason(reason) &&
              !(isCodedFailure(reason.error) && reason.error.code === "QUARK_READ_TIMEOUT")),
        )
          ? Effect.andThen(
              Effect.promise(() => rm(file, { force: true })),
              Ref.set(listing, Option.none()),
            )
          : Effect.void,
      ),
    );

  const reading = <A, E>(
    commit: string,
    expected: Expected,
    read: (archive: string) => Effect.Effect<A, E>,
  ) => Effect.flatMap(archive(commit, expected), (file) => readingKept(file, read));

  return {
    /** Every entry of a commit, with the bytes of the files a page reads
     * held in memory, read once per commit, whoever asks: only the newest is
     * kept, and a read of an older one reads its archive again. */
    listed: (commit: string, expected: Expected) =>
      inLane(
        Effect.gen(function* () {
          const known = yield* Ref.get(listing);
          if (Option.isSome(known) && known.value.commit === commit) return known.value.listed;
          const read = yield* reading(commit, expected, listArchive);
          yield* Ref.set(listing, Option.some({ commit, listed: read }));
          return read;
        }),
      ),
    /** One file of a commit read from its archive, past what a listing holds. */
    readFile: (commit: string, expected: Expected, path: string, maxBytes: number) =>
      inLane(
        reading(commit, expected, (file) =>
          Effect.suspend(() => {
            let found: Buffer | undefined;
            return eachRepositoryEntry(file, (inRepository, entry) =>
              Effect.gen(function* () {
                // One past the bound is the caller's to refuse, not the archive's fault.
                if (inRepository === path && entry.kind === "file" && entry.size <= maxBytes)
                  found = yield* bytesOf(entry.content);
              }),
            ).pipe(Effect.map(() => found));
          }),
        ),
      ),
    /** The commit's files, held in the caller's scope; they must be
     * `expected.tree`, as its archive was when it was kept. On a fresh
     * download, unpacks and tree-hashes once directly into the caller's
     * folder before keeping the archive. */
    quarkAt: (commit: string, expected: Expected) =>
      Effect.flatMap(temporary, (root) =>
        inLane(
          Effect.gen(function* () {
            const unpack = (from: string) => unpackChecked(root, from, commit, expected.tree);
            const file = join(folder, `${commit}.tar.gz`);
            if (yield* kept(file)) return yield* readingKept(file, unpack);
            const { verified } = yield* downloadAndKeep(commit, expected, unpack);
            return verified;
          }),
        ),
      ),
    forget: inLane(removeTree(folder).pipe(Effect.catch(({ cause }) => Effect.die(cause)))),
  };
};

const treeMismatch = (commit: string, found: string, tree: string) =>
  new ArchiveMismatch({
    report: `The archive of ${commit} holds tree ${found}, where its pin says ${tree}`,
  });

const unpackChecked = (root: string, archive: string, commit: string, tree: string) =>
  fetchedQuark(root, tree, (tar) => takeFolder(archive, tar), {
    mismatch: (found) => Effect.fail(treeMismatch(commit, found, tree)),
  });

/** Refuses an archive whose files aren't Git's `tree`, before it is kept. */
const checkTree = (archive: string, commit: string, tree: string) =>
  Effect.flatMap(temporary, (root) => unpackChecked(root, archive, commit, tree));

/** Writes an archive's body to `part`, refusing past its bound and, where
 * the listing says them, any size or sha256 but its own; the caller's
 * interruption ends the download where it is. */
const download = (
  response: Response,
  commit: string,
  part: string,
  expected: ListedPin["archive"] | undefined,
) =>
  Effect.gen(function* () {
    const bound = expected?.size ?? ARCHIVE_MAX_BYTES;
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > bound)
      return yield* Effect.fail(
        new ArchiveMismatch({ report: `The archive of ${commit} is ${declared} bytes` }),
      );
    const body = response.body;
    if (!body) return yield* Effect.fail(failed(`The archive of ${commit} came with no body`));
    const hash = createHash("sha256");
    let bytes = 0;
    yield* tryPromiseToEnd({
      try: (signal) =>
        pipeline(
          Readable.fromWeb(body as WebStream<Uint8Array>),
          new Transform({
            transform(chunk: Buffer, _, next) {
              bytes += chunk.length;
              if (bytes > bound)
                next(
                  new ArchiveMismatch({
                    report: `The archive of ${commit} is past ${bound} bytes`,
                  }),
                );
              else {
                hash.update(chunk);
                next(null, chunk);
              }
            },
          }),
          createWriteStream(part, { flags: "wx", mode: 0o600 }),
          { signal },
        ),
      catch: (error) =>
        isSiteFailed(error) || isMismatch(error)
          ? error
          : unreachable(`Downloading the archive of ${commit} failed: ${problemText(error)}`),
    });
    if (!expected) return;
    if (bytes !== expected.size)
      return yield* Effect.fail(
        new ArchiveMismatch({
          report: `The archive of ${commit} is ${bytes} bytes, where the listing says ${expected.size}`,
        }),
      );
    const sha256 = hash.digest("hex");
    if (sha256 !== expected.sha256)
      return yield* Effect.fail(
        new ArchiveMismatch({
          report: `The archive of ${commit} has sha256 ${sha256}, where the listing says ${expected.sha256}`,
        }),
      );
  });

/** A response's text, refusing past `limit` bytes. */
const bounded = Effect.fn("bounded")(function* (response: Response, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  if (response.body)
    yield* Effect.acquireUseRelease(
      Effect.sync(() => Readable.fromWeb(response.body as WebStream<Uint8Array>)),
      (body) =>
        Stream.fromAsyncIterable(body, diskFailed).pipe(
          Stream.runForEach((chunk) =>
            Effect.suspend(() => {
              size += (chunk as Buffer).length;
              if (size > limit)
                return Effect.fail(diskFailed(new Error(`More than ${limit} bytes`)));
              chunks.push(chunk as Buffer);
              return Effect.void;
            }),
          ),
        ),
      (body) =>
        Effect.sync(() => {
          body.destroy();
        }),
    );
  return Buffer.concat(chunks).toString("utf8");
});

/** Every entry in the one top folder a repository archive must have. */
const eachRepositoryEntry = <E>(
  archive: string,
  visit: (path: string, entry: TarEntry) => Effect.Effect<void, E>,
) =>
  Effect.suspend(() => {
    let top: string | undefined;
    return eachEntry(
      createReadStream(archive),
      (entry) =>
        Effect.gen(function* () {
          const [first = "", ...rest] = entry.path.replace(/\/+$/, "").split("/");
          top ??= first;
          if (first !== top)
            return yield* failed(`The archive holds ${entry.path} outside ${top}/`);
          if (rest.length) yield* visit(rest.join("/"), entry);
        }),
      {
        entries: ARCHIVE_LIMITS.entries,
        bytes: ARCHIVE_LIMITS.unpacked,
        deadlineMs: ARCHIVE_MS,
        gzip: true,
      },
    ).pipe(
      Effect.mapError((error) =>
        error instanceof DiskFailed
          ? failed(`The archive of the marketplace can't be read: ${problemText(error.cause)}`)
          : error,
      ),
    );
  });

/** Adds the repository's plain files: a link or a submodule refuses it. */
const takeFolder = (archive: string, tar: QuarkTar) =>
  eachRepositoryEntry(archive, (inRepository, entry) =>
    Effect.gen(function* () {
      if (entry.kind === "folder") return;
      const refused = notPlainFile(inRepository, entry.kind);
      if (refused) return yield* Effect.fail(refused);
      yield* tar.add(inRepository, entry.executable, entry.size, entry.content);
    }),
  );

const bytesOf = (content: Stream.Stream<Buffer, DiskFailed>) =>
  content.pipe(
    Stream.runCollect,
    Effect.map((chunks) => Buffer.concat(chunks)),
  );

/** Reads an archive once into what its page needs, holding at most
 * `ARCHIVE_LIMITS.held` bytes of files; the rest are read again when asked. */
const listArchive = (archive: string) =>
  Effect.suspend(() => {
    const entries: TreeEntry[] = [];
    const held = new Map<string, Buffer>();
    let holding = 0;
    return Effect.as(
      eachRepositoryEntry(archive, (path, entry) =>
        Effect.gen(function* () {
          if (entry.kind === "folder") return;
          entries.push({ path, kind: entry.kind === "file" ? "file" : "link", size: entry.size });
          if (
            entry.kind === "file" &&
            path.split("/").length <= 3 &&
            entry.size <= MARKETPLACE_LIMITS.screenshotBytes &&
            holding + entry.size <= ARCHIVE_LIMITS.held
          ) {
            holding += entry.size;
            held.set(path, yield* bytesOf(entry.content));
          }
        }),
      ),
      { entries, held } satisfies Listed,
    );
  });
