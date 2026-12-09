import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Unsaved } from "../home/file.ts";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { loadMarketplaces, type Marketplace, saveMarketplaces } from "../home/marketplaces.ts";
import { parseSourceManifest } from "../sdk/build/source-manifest.ts";
import { type Coded, matterFailure } from "../sdk/coded-error.ts";
import {
  failureAccount,
  issuesText,
  type Problem,
  problemAccount,
  problemOf,
  problemText,
} from "../sdk/errors.ts";
import { InvalidInput } from "../sdk/failures.ts";
import { kitStanding, newerKitRefusal } from "../sdk/kit-version.ts";
import {
  listedSource,
  MARKETPLACE_LIMITS,
  type MarketplacePage,
  type MarketplaceQuarkView,
  type MarketplacesSnapshot,
  type MarketplaceView,
  marketplaceLayout,
  OFFICIAL_MARKETPLACE,
  officialRepository,
  officialSpelling,
  type QuarkFiles,
} from "../sdk/marketplace.ts";
import {
  type ListEntry,
  parseMarketplaceManifest,
  parseQuarkSummary,
} from "../sdk/marketplace-schema.ts";
import type { ListedPin } from "../sdk/marketplace-site.ts";
import { gitRemoteRefusal, gitSourceInputSchema } from "../sdk/quark-installs.ts";
import { knownPlatforms } from "../sdk/quark-platforms.ts";
import { sharedRuns } from "../shared-runs.ts";
import {
  EntryNeedsNewerMatter,
  EntryPinMismatch,
  EntryRefused,
  MarketplaceNeedsNewerMatter,
  OfficialSpelling,
} from "./failures.ts";
import { isGitError } from "./git.ts";
import {
  type OfficialListing,
  type ReadFailure,
  Repositories,
  type Snapshot,
} from "./repositories.ts";

/** A marketplace as the person added it, exactly as written. */
const marketplaceSchema = Schema.Struct({
  url: gitSourceInputSchema.fields.url,
  ref: gitSourceInputSchema.fields.ref,
});

const SCREENSHOT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
const dataUrl = (bytes: Buffer, type: string) => `data:${type};base64,${bytes.toString("base64")}`;
/** A listed quark's place, as its source names it: a repository and a folder in it. */
const placeKey = (url: string, path: string | undefined) => JSON.stringify([url, path ?? null]);
/** A marketplace is its address and branch together: re-added on another
 * branch, it is another marketplace, and nothing of the first's reads is its. */
const keyOf = (marketplace: Marketplace) =>
  JSON.stringify([marketplace.url, marketplace.ref ?? null]);

/** A listed quark's files, and the commit they are read from: the
 * marketplace's, or, for a list's entry, its own repository's. The official
 * marketplace's listing names no files: its page finds them in the commit's
 * archive, downloaded only then, and one for a newer kit reads nothing. */
interface Listed {
  at: Snapshot;
  files?: QuarkFiles;
  newer?: true;
}

/** What reading one marketplace found: what lists it, and each quark's files
 * its page is read from, by its place (`placeKey`). */
interface Found {
  header: Pick<MarketplaceView, "name" | "description" | "icon" | "problem">;
  read: MarketplaceView["read"];
  files: ReadonlyMap<string, Listed>;
}

/** What Matter holds of the marketplaces: the person's list as saved (or
 * why it can't be read), what each read found, and the reads running. */
interface State {
  readonly list: readonly Marketplace[];
  readonly problem: Problem | undefined;
  readonly found: ReadonlyMap<string, Found>;
  readonly reading: ReadonlySet<string>;
}

class MarketplaceUnknown extends matterFailure<MarketplaceUnknown>()("MARKETPLACE_UNKNOWN", {
  fields: { url: Schema.String },
  message: "That marketplace isn't in your list any more",
  guidance: "Choose one from the side list.",
  agentGuidance: ({ url }) =>
    `No marketplace ${url} is listed. Name one of the marketplaces matter_marketplaces lists, by its url.`,
}) {}
const unknownMarketplace = (url: string) => new MarketplaceUnknown({ url });

class MarketplaceOfficial extends matterFailure<MarketplaceOfficial>()("MARKETPLACE_OFFICIAL", {
  message: "Matter's own marketplace stays listed",
  guidance: "Remove one of the marketplaces the person added.",
}) {}

class MarketplaceQuarkUnknown extends matterFailure<MarketplaceQuarkUnknown>()(
  "MARKETPLACE_QUARK_UNKNOWN",
  {
    fields: { folder: Schema.optionalKey(Schema.String), url: Schema.String },
    message: "This quark isn't in the marketplace any more",
    guidance: "Reload the marketplace.",
    agentGuidance: ({ folder, url }) =>
      `${folder ?? "That quark"} isn't in ${url} as last read. Read the marketplace again, then open the quark from it.`,
  },
) {}

/** A marketplace that changed while its quark's page was read. */
class MarketplaceChangedLooking extends matterFailure<MarketplaceChangedLooking>()(
  "MARKETPLACE_CHANGED",
  {
    fields: { marketplace: Schema.optionalKey(Schema.String), url: Schema.String },
    unsent: ["marketplace"],
    message: ({ marketplace }) =>
      `${marketplace ?? "The marketplace"} changed while you were looking`,
    guidance: "Reload the marketplace, then open the quark again.",
    agentGuidance: ({ url }) => `${url} changed since it was read.`,
  },
) {}
/** A marketplace that changed since the person was asked about removing it. */
class MarketplaceChangedSinceAsked extends matterFailure<MarketplaceChangedSinceAsked>()(
  "MARKETPLACE_CHANGED",
  {
    fields: { url: Schema.String },
    message: ({ url }) => `${url} changed since the person was asked`,
    guidance: "List the marketplaces again, then ask about the one listed now.",
  },
) {}

class MarketplaceAddedAlready extends matterFailure<MarketplaceAddedAlready>()(
  "MARKETPLACE_ADDED_ALREADY",
  {
    fields: { url: Schema.String },
    message: "You've already added this marketplace",
    guidance: "Find it in the side list.",
    agentGuidance: ({ url }) => `${url} is listed already. Read it again to see what it holds now.`,
  },
) {}

/** A read that work it waited on ended by interruption, with no failure of
 * its own: shown and logged as the read's failure, never a silent earlier
 * state. */
class MarketplaceReadStopped extends matterFailure<MarketplaceReadStopped>()(
  "MARKETPLACE_READ_STOPPED",
  {
    message: "Reading the marketplace stopped before it finished",
    guidance: "Reload the marketplace.",
  },
) {}

/** The person's list of marketplaces can't be read: which file, and why, is
 * its report. */
class MarketplacesUnreadable extends matterFailure<MarketplacesUnreadable>()(
  "MARKETPLACES_UNREADABLE",
  {
    fields: { report: Schema.optionalKey(Schema.String) },
    message: "Your list of marketplaces can't be read",
    agentGuidance: "Edit or remove it, then open the marketplaces again.",
  },
) {}

/** A change to the person's list that isn't allowed now. */
type ListRefusal =
  | Coded<
      | "MARKETPLACES_UNREADABLE"
      | "MARKETPLACE_ADDED_ALREADY"
      | "MARKETPLACE_OFFICIAL"
      | "MARKETPLACE_UNKNOWN"
      | "MARKETPLACE_CHANGED"
      | "MARKETPLACE_OFFICIAL_URL"
    >
  | InvalidInput
  | Unsaved;

/**
 * The marketplaces Matter lists: its own first, then the person's, in the
 * order added (`<home>/marketplaces.json`). Each is read when asked, never on
 * a timer: the first ask reads those not read yet, `again` reads one anew, and
 * asks while a read runs share it. What a read found serves the window and
 * every agent until the next.
 */
export class Marketplaces extends Context.Service<
  Marketplaces,
  {
    readonly snapshot: Effect.Effect<MarketplacesSnapshot>;
    /** Every change: a read starting or ending, a marketplace added or removed. */
    readonly changes: Stream.Stream<MarketplacesSnapshot>;
    /** Reads the marketplaces not read yet, or `url` alone, anew with
     * `again`; answers once those reads end. */
    readonly read: (options?: {
      url?: string;
      again?: boolean;
    }) => Effect.Effect<MarketplacesSnapshot, MarketplaceUnknown>;
    /** A listed quark's page, by its source's repository and folder: its
     * README and screenshots at the commit last read. */
    readonly page: (
      url: string,
      path: string | undefined,
    ) => Effect.Effect<
      MarketplacePage,
      | Coded<
          | "MARKETPLACE_QUARK_UNKNOWN"
          | "MARKETPLACE_CHANGED"
          | "QUARK_NEEDS_NEWER_MATTER"
          | "MARKETPLACE_ENTRY_NOT_A_QUARK"
        >
      | ReadFailure
    >;
    /** Adds a marketplace the person chose, as written, and reads it. */
    readonly add: (raw: unknown) => Effect.Effect<MarketplacesSnapshot, ListRefusal>;
    /** The person's marketplace at `url`, which may be removed: Matter's own
     * stays, and one not listed is not found. */
    readonly removable: (url: string) => Effect.Effect<Marketplace, ListRefusal>;
    /** Removes one of the person's marketplaces, and Matter's copy of it; its
     * quarks stay installed. With `shown`, only while it still has the branch
     * the person was shown. */
    readonly remove: (
      url: string,
      shown?: { ref: string | undefined },
    ) => Effect.Effect<MarketplacesSnapshot, ListRefusal>;
  }
>()("@matter/Marketplaces") {
  /** The person's list as saved, beside Matter's own marketplace. */
  // Suspended: `make` is declared below the class.
  static readonly layer = Layer.effect(
    Marketplaces,
    Effect.suspend(() => make({ url: OFFICIAL_MARKETPLACE.url })),
  );
  /** With `official` in place of Matter's own marketplace, as a test reads one of its own. */
  static readonly layerTest = (official: Marketplace) => Layer.effect(Marketplaces, make(official));
}

const make = Effect.fn("Marketplaces.make")(function* (official: Marketplace) {
  const { path: home } = yield* Home;
  const files = yield* HomeFiles;
  const repositories = yield* Repositories;
  const state = yield* SubscriptionRef.make<State>({
    ...(yield* opened(home, files)),
    found: new Map(),
    reading: new Set(),
  });
  const reads = yield* sharedRuns(yield* FiberMap.make<string, void, never>());
  /** Changes to the person's list take turns, so none is lost to another. */
  const writing = (yield* Semaphore.make(1)).withPermit;

  const all = (now: State) => [
    { marketplace: official, official: true },
    ...now.list.map((marketplace) => ({ marketplace, official: false })),
  ];
  const view = (now: State): MarketplacesSnapshot => ({
    marketplaces: all(now).map(({ marketplace, official }) => {
      const found = now.found.get(keyOf(marketplace));
      const read: MarketplaceView["read"] = now.reading.has(keyOf(marketplace))
        ? { state: "reading" }
        : (found?.read ?? { state: "unread" });
      // Matter's own is always "Matter"; any other is what its creator calls it.
      const { name: own, ...header } = found?.header ?? {};
      const name = official ? OFFICIAL_MARKETPLACE.name : own;
      return {
        url: marketplace.url,
        ...(marketplace.ref ? { ref: marketplace.ref } : {}),
        official,
        ...(name ? { name } : {}),
        ...header,
        read,
      };
    }),
    ...(now.problem ? { problem: now.problem } : {}),
  });
  const snapshot = Effect.map(SubscriptionRef.get(state), view);
  const reading = (key: string, on: boolean) =>
    SubscriptionRef.update(state, (now) => {
      const next = new Set(now.reading);
      if (on) next.add(key);
      else next.delete(key);
      return { ...now, reading: next };
    });

  /** Reads one marketplace, joining a read of it already running. The read
   * runs in the service's own scope: one caller's interruption ends only
   * its wait. */
  const readOne = (marketplace: Marketplace) => {
    const key = keyOf(marketplace);
    return reads(
      key,
      Effect.gen(function* () {
        yield* reading(key, true);
        const found = yield* find(repositories, marketplace);
        // Removed while it read: nothing of it stays.
        yield* SubscriptionRef.update(state, (now) =>
          all(now).some((each) => keyOf(each.marketplace) === key)
            ? { ...now, found: new Map(now.found).set(key, found) }
            : now,
        );
      }).pipe(Effect.ensuring(reading(key, false))),
    );
  };

  /** Writes the person's list, then holds it: what is on disk is what
   * lists. A write that has begun finishes. */
  const save = (list: readonly Marketplace[], forget?: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        yield* saveMarketplaces(home, list, files);
        yield* SubscriptionRef.update(state, (now) => {
          const found = new Map(now.found);
          if (forget !== undefined) found.delete(forget);
          return { ...now, list, found };
        });
      }),
    );

  const removable = (url: string) =>
    Effect.flatMap(SubscriptionRef.get(state), (now): Effect.Effect<Marketplace, ListRefusal> => {
      if (url === official.url) return Effect.fail(new MarketplaceOfficial());
      const listed = now.list.find((each) => each.url === url);
      return listed ? Effect.succeed(listed) : Effect.fail(unknownMarketplace(url));
    });

  return Marketplaces.of({
    snapshot,
    changes: Stream.map(SubscriptionRef.changes(state), view),
    read: Effect.fn("Marketplaces.read")(function* (options = {}) {
      const now = yield* SubscriptionRef.get(state);
      if (
        options.url !== undefined &&
        !all(now).some(({ marketplace }) => marketplace.url === options.url)
      )
        return yield* Effect.fail(unknownMarketplace(options.url));
      const chosen = all(now).filter(
        ({ marketplace }) =>
          (options.url === undefined || marketplace.url === options.url) &&
          (options.again || !now.found.has(keyOf(marketplace))),
      );
      yield* Effect.forEach(chosen, ({ marketplace }) => readOne(marketplace), {
        concurrency: "unbounded",
        discard: true,
      });
      return yield* snapshot;
    }),
    page: Effect.fn("Marketplaces.page")(function* (url, folder) {
      const now = yield* SubscriptionRef.get(state);
      const found = all(now)
        .map(({ marketplace }) => now.found.get(keyOf(marketplace)))
        .find((each) => each?.files.has(placeKey(url, folder)));
      const listed = found?.files.get(placeKey(url, folder));
      if (!found || !listed)
        return yield* Effect.fail(
          new MarketplaceQuarkUnknown({ ...(folder === undefined ? {} : { folder }), url }),
        );
      const { at } = listed;
      // Written for a newer kit: its tile says so, and nothing is fetched.
      const newer = listed.newer && newerKitRefusal({ kit: listed.at.listed?.kit });
      if (newer) return yield* Effect.fail(newer);
      // An update check may have moved Matter's copy past the commit this
      // read. The official marketplace's archive fails as itself: a
      // download that isn't what its listing says is no change.
      const read = (path: string, bound: number) =>
        listed.files
          ? at.read(path, bound).pipe(
              Effect.mapError(
                () =>
                  new MarketplaceChangedLooking({
                    ...(found.header.name === undefined ? {} : { marketplace: found.header.name }),
                    url,
                  }),
              ),
            )
          : at.read(path, bound);
      const files = listed.files ?? (yield* rootQuark(at, url));
      const readme =
        files.readme === undefined
          ? undefined
          : (yield* read(files.readme, MARKETPLACE_LIMITS.readmeBytes)).toString("utf8");
      const screenshots = yield* Effect.forEach(
        files.screenshots,
        (path) => {
          const type = SCREENSHOT_TYPES[path.split(".").pop()?.toLowerCase() ?? ""] ?? "image/png";
          return Effect.map(read(path, MARKETPLACE_LIMITS.screenshotBytes), (bytes) =>
            dataUrl(bytes, type),
          );
        },
        { concurrency: "unbounded" },
      );
      // The listing validated this exact manifest. A newer kit's declarations
      // aren't ours to interpret; its pictures and README still open.
      const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
        (yield* read(files.manifest, MARKETPLACE_LIMITS.textBytes)).toString("utf8"),
      ).pipe(Effect.orDie);
      const permissions =
        kitStanding(manifest) === "newer" ? [] : (parseSourceManifest(manifest).permissions ?? []);
      // The page has one prose body for windows and agents alike. Keep the
      // manifest's action names literal, even when they contain Markdown.
      const actions = permissions.length
        ? `## Allowed actions\n\n${permissions.map(({ title }) => `- ${title.replace(/[\\`*_{}[\]<>()#+.!|~-]/g, "\\$&")}`).join("\n")}`
        : undefined;
      const prose = [readme, actions].filter((part) => part !== undefined).join("\n\n");
      return { ...(prose ? { readme: prose } : {}), screenshots };
    }),
    add: Effect.fn("Marketplaces.add")(function* (raw) {
      const marketplace = yield* Schema.decodeUnknownEffect(marketplaceSchema, {
        onExcessProperty: "error",
      })(raw).pipe(
        Effect.mapError((error) => new InvalidInput({ description: issuesText(error) })),
      );
      // Another spelling of one of Matter's own would be read through Git, unsigned.
      const spelled = officialSpelling(marketplace.url);
      if (spelled && spelled.canonical !== marketplace.url)
        return yield* Effect.fail(
          new OfficialSpelling({ url: marketplace.url, canonical: spelled.canonical }),
        );
      yield* writing(
        Effect.gen(function* () {
          const now = yield* SubscriptionRef.get(state);
          if (now.problem) return yield* Effect.fail(unreadableAgain(now.problem));
          if (all(now).some((each) => each.marketplace.url === marketplace.url))
            return yield* Effect.fail(new MarketplaceAddedAlready({ url: marketplace.url }));
          yield* save([...now.list, marketplace]);
        }),
      );
      yield* readOne(marketplace);
      return yield* snapshot;
    }),
    removable,
    remove: Effect.fn("Marketplaces.remove")(function* (url, shown) {
      yield* writing(
        Effect.gen(function* () {
          const removed = yield* removable(url);
          if (shown && removed.ref !== shown.ref)
            return yield* Effect.fail(new MarketplaceChangedSinceAsked({ url }));
          const now = yield* SubscriptionRef.get(state);
          yield* save(
            now.list.filter((each) => each !== removed),
            keyOf(removed),
          );
        }),
      );
      yield* repositories.forget(url);
      return yield* snapshot;
    }),
  });
});

/** The person's list as saved; one that can't be read lists Matter's own
 * alone, with why, and is never written over. */
const opened = (home: string, files: HomeFiles["Service"]) =>
  loadMarketplaces(home, files).pipe(
    Effect.map((list): Pick<State, "list" | "problem"> => ({ list, problem: undefined })),
    Effect.catch((cause) => {
      const problem = problemOf(
        new MarketplacesUnreadable({
          report: [`${home}/marketplaces.json: ${problemText(cause)}`, problemOf(cause).report]
            .filter(Boolean)
            .join("\n"),
        }),
      );
      return Effect.as(
        Effect.logWarning(`The marketplaces couldn't be read: ${problemAccount(problem)}`),
        { list: [], problem },
      );
    }),
  );

/** The list's own failure, refusing a change to a list that can't be read:
 * the one `opened` kept, made again from its report. */
const unreadableAgain = ({ report }: Problem) =>
  new MarketplacesUnreadable(report ? { report } : {});

/** A listed quark as its tile shows it, and its files where it has some. */
interface Entry {
  view: MarketplaceQuarkView;
  files?: Listed;
}

/** Reads one marketplace whole. Every failure is what its read shows, and
 * goes to Matter's log too. A list's entry that can't be read is that
 * entry's problem alone. */
const find = (repositories: Repositories["Service"], marketplace: Marketplace) =>
  Effect.gen(function* () {
    const listing = yield* repositories.listing(marketplace.url);
    if (listing) return yield* fromListing(marketplace, listing);
    // Marketplace reads of Matter's own repositories stay on the signed site transport.
    const source =
      officialRepository(marketplace.url) !== undefined
        ? { ...marketplace, list: { url: OFFICIAL_MARKETPLACE.url } }
        : marketplace;
    const resolved = yield* repositories.resolve(source).pipe(
      Effect.map((resolved) => ({ resolved })),
      // A repository just made has no branch yet: an empty marketplace.
      Effect.catchIf(
        (error) => !marketplace.ref && isGitError(error) && error.code === "GIT_REF_NOT_FOUND",
        (error) =>
          Effect.flatMap(repositories.isEmpty(marketplace.url), (empty) =>
            empty ? Effect.succeed({ empty: true as const }) : Effect.fail(error),
          ),
      ),
    );
    if ("empty" in resolved)
      return {
        header: {},
        read: { state: "read", quarks: [] },
        files: new Map(),
      } satisfies Found;
    const snapshot = yield* repositories.at(source, resolved.resolved);
    const layout = marketplaceLayout(yield* snapshot.entries);
    const { header, list } = yield* headerOf(snapshot, layout);
    const entries = list
      ? yield* listedQuarks(repositories, marketplace, list)
      : yield* folderQuarks(snapshot, layout);
    return {
      header,
      read: { state: "read", commit: snapshot.commit, quarks: entries.map(({ view }) => view) },
      files: new Map(
        entries.flatMap(({ view, files }) => {
          if (!files) return [];
          const { url, path } = listedSource(marketplace, view);
          return [[placeKey(url, path), files] as const];
        }),
      ),
    } satisfies Found;
  }).pipe(
    Effect.catchCause(
      <E>(cause: Cause.Cause<E>): Effect.Effect<never, E | MarketplaceReadStopped> =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.fail(new MarketplaceReadStopped())
          : Effect.failCause(cause),
    ),
    Effect.catch((error) => {
      const problem = problemOf(error);
      const found: Found = { header: {}, read: { state: "failed", problem }, files: new Map() };
      return Effect.as(
        Effect.logWarning(`${marketplace.url} couldn't be read: ${failureAccount(error)}`),
        found,
      );
    }),
  );

/** The quarks in a marketplace's folders, or the one at its root. */
const folderQuarks = (at: Snapshot, layout: ReturnType<typeof marketplaceLayout>) =>
  Effect.gen(function* () {
    const folders = yield* at.folders;
    return yield* Effect.forEach(
      layout.quarks,
      (slot): Effect.Effect<Entry, ReadFailure | FolderMissing> => {
        const where = slot.folder === undefined ? {} : { folder: slot.folder };
        if ("problem" in slot) return Effect.succeed({ view: slot });
        return quarkEntry(at, slot, where, () =>
          slot.folder === undefined ? at.tree(undefined) : Effect.succeed(folders.get(slot.folder)),
        );
      },
      { concurrency: "unbounded" },
    );
  });

/** How many repositories of a list are read at once. */
const LISTED_READS = 8;

/** The repositories a list names, in its order, each one quark: at its
 * root on its default branch, or at the commit and folder its pin names. One
 * that can't be read, named twice, or isn't one quark is its entry's
 * problem, and Matter's log says why. A pin for a newer kit than this
 * Matter's is read no further, nor is an entry this Matter can't read. */
const listedQuarks = (
  repositories: Repositories["Service"],
  marketplace: Marketplace,
  list: readonly ListEntry[],
) =>
  Effect.forEach(
    list,
    (entry, index): Effect.Effect<Entry> => {
      const url = entry.kind === "url" || entry.kind === "pin" ? entry.url : entry.url;
      const where = {
        ...(url === undefined ? {} : { url }),
        ...(entry.kind === "pin" && entry.path !== undefined ? { folder: entry.path } : {}),
      };
      return Effect.gen(function* () {
        if (entry.kind === "unknown") return yield* new EntryNeedsNewerMatter(where);
        if (entry.kind === "refused")
          return yield* new EntryRefused({ url: entry.url ?? "", reason: entry.problem });
        const first = list.findIndex(
          (other) =>
            (other.kind === "url" || other.kind === "pin") &&
            other.url === entry.url &&
            (other.kind === "pin" ? other.path : undefined) ===
              (entry.kind === "pin" ? entry.path : undefined),
        );
        if (first < index) return yield* new EntryTwice({ url: entry.url });
        if (entry.kind === "pin") {
          const newer = newerKitRefusal({ kit: entry.kit });
          if (newer) return yield* Effect.fail(newer);
        }
        return yield* listedQuark(repositories, marketplace, entry);
      }).pipe(
        Effect.catch((error) => {
          const { code, message } = problemOf(error);
          const view = { ...where, problem: message, ...(code ? { code } : {}) };
          return Effect.as(
            Effect.logWarning(
              `${url ?? "An entry"}, listed by ${marketplace.url}, couldn't be read: ${failureAccount(error)}`,
            ),
            { view },
          );
        }),
      );
    },
    { concurrency: LISTED_READS },
  );

/** One repository a list names, one quark: at its root on its default
 * branch, or at the commit its pin names, in its pin's folder, which must be
 * the pin's tree. Matter's own marketplace lists only Matter's own
 * repositories, which its site serves. */
const listedQuark = (
  repositories: Repositories["Service"],
  marketplace: Marketplace,
  entry: Extract<ListEntry, { kind: "url" | "pin" }>,
) =>
  Effect.gen(function* () {
    const { url } = entry;
    const refused =
      gitRemoteRefusal(url) ??
      (officialRepository(marketplace.url) !== undefined && officialRepository(url) === undefined
        ? "Matter's marketplace lists only Matter's own repositories"
        : undefined);
    if (refused !== undefined) return yield* new EntryRefused({ url, reason: refused });
    const pin = entry.kind === "pin" ? entry : undefined;
    const resolved = pin
      ? { ref: pin.commit, commit: pin.commit, pinned: true }
      : yield* repositories.resolve({ url });
    const whole = yield* repositories.at({ url }, resolved);
    const at = pin?.path === undefined ? whole : within(whole, pin.path);
    const where = { url, ...(pin?.path === undefined ? {} : { folder: pin.path }) };
    const [slot] = marketplaceLayout(yield* at.entries).quarks;
    if (!slot || slot.folder !== undefined) return yield* new EntryNotAQuark({ url });
    if ("problem" in slot) return { view: { ...where, problem: slot.problem } } satisfies Entry;
    if (pin) {
      const tree = yield* at.tree(undefined);
      if (tree !== pin.tree)
        return yield* new EntryPinMismatch({ url, commit: pin.commit, tree: pin.tree });
    }
    const read = yield* quarkEntry(at, slot, where, () => at.tree(undefined));
    return pin && "quark" in read.view
      ? ({ ...read, view: { ...read.view, pinned: true } } satisfies Entry)
      : read;
  });

/** A commit's folder `path`, read as a repository whose root it is. */
const within = (at: Snapshot, path: string): Snapshot => {
  const prefix = `${path}/`;
  return {
    commit: at.commit,
    entries: Effect.map(at.entries, (entries) =>
      entries.flatMap((entry) =>
        entry.path.startsWith(prefix) ? [{ ...entry, path: entry.path.slice(prefix.length) }] : [],
      ),
    ),
    read: (inner, maxBytes) => at.read(`${prefix}${inner}`, maxBytes),
    tree: (inner) => at.tree(inner === undefined ? path : `${prefix}${inner}`),
    folders: Effect.succeed(new Map()),
  };
};

/** The official marketplace, from its listing alone: each tile as the
 * listing says it, its page read from its archive when it is opened. */
const fromListing = (marketplace: Marketplace, official: OfficialListing) =>
  Effect.gen(function* () {
    const { listing } = official;
    // Each tile is made from the pin it shows: nothing here reaches Git.
    const entries = yield* Effect.forEach(listing.quarks, (entry) =>
      entry.ok
        ? listingEntry(official, entry.pin)
        : Effect.succeed<Entry>({ view: unreadableView(entry.url) }),
    );
    return {
      header: {
        name: listing.name,
        ...(listing.description === undefined ? {} : { description: listing.description }),
      },
      read: { state: "read", commit: listing.commit, quarks: entries.map(({ view }) => view) },
      files: new Map(
        entries.flatMap(({ view, files }) => {
          if (!files) return [];
          const { url, path } = listedSource(marketplace, view);
          return [[placeKey(url, path), files] as const];
        }),
      ),
    } satisfies Found;
  });

/** A listing's entry this Matter can't read: one row of its own. */
const unreadableView = (url: string | undefined): MarketplaceQuarkView => {
  const { code, message } = problemOf(new EntryNeedsNewerMatter(url === undefined ? {} : { url }));
  return { ...(url === undefined ? {} : { url }), problem: message, ...(code ? { code } : {}) };
};

/** One pin of the listing as its tile shows it. Nothing is downloaded. */
const listingEntry = (official: OfficialListing, pin: ListedPin) =>
  Effect.gen(function* () {
    const { platforms, ...summary } = pin.summary;
    const at = yield* official.snapshot(pin);
    const newer = kitStanding({ kit: pin.kit }) === "newer";
    return {
      view: {
        url: pin.url,
        tree: pin.tree,
        commit: pin.commit,
        quark: {
          ...summary,
          ...(platforms === undefined ? {} : { platforms: knownPlatforms(platforms) }),
          kit: pin.kit,
        },
        readme: pin.readme,
        screenshots: pin.screenshots,
      },
      files: { at, ...(newer ? { newer: true as const } : {}) },
    } satisfies Entry;
  });

/** The one quark at the root of a commit, as its page reads it. */
const rootQuark = (at: Snapshot, url: string) =>
  Effect.gen(function* () {
    const [slot] = marketplaceLayout(yield* at.entries).quarks;
    if (!slot || slot.folder !== undefined || "problem" in slot)
      return yield* new EntryNotAQuark({ url });
    return slot;
  });

/** A quark's tile from its quark.json, icon and Git's ID of its folder
 * (`tree`, none when Git doesn't name it), and the files its page reads. */
const quarkEntry = (
  at: Snapshot,
  slot: QuarkFiles,
  where: { folder?: string; url?: string },
  tree: () => Effect.Effect<string | undefined, ReadFailure>,
) =>
  Effect.gen(function* () {
    const text = yield* at.read(slot.manifest, MARKETPLACE_LIMITS.textBytes);
    const parsed = parseQuarkSummary(text.toString("utf8"));
    if (!parsed.ok) return { view: { ...where, problem: parsed.problem } } satisfies Entry;
    const icon = slot.icon
      ? dataUrl(yield* at.read(slot.icon, MARKETPLACE_LIMITS.iconBytes), "image/svg+xml")
      : undefined;
    const found = yield* tree();
    if (!found)
      return yield* new FolderMissing(slot.folder === undefined ? {} : { folder: slot.folder });
    return {
      view: {
        ...where,
        tree: found,
        ...(where.url === undefined ? {} : { commit: at.commit }),
        quark: { ...parsed.value, ...(icon ? { icon } : {}) },
        readme: slot.readme !== undefined,
        screenshots: slot.screenshots.length,
      },
      files: { at, files: slot },
    } satisfies Entry;
  });

/** A quark.json listed in a folder Git doesn't name: what the read shows. */
class FolderMissing extends matterFailure<FolderMissing>()("MARKETPLACE_FOLDER_MISSING", {
  fields: { folder: Schema.optional(Schema.String) },
  message: "The marketplace lists a quark whose folder is missing.",
  agentGuidance: ({ folder }) => `${folder} has a quark.json but no folder`,
  guidance: "Ask your agent to check the quark's files.",
}) {}

/** A repository a list names a second time: the first is shown. */
class EntryTwice extends matterFailure<EntryTwice>()("MARKETPLACE_ENTRY_TWICE", {
  fields: { url: Schema.String },
  message: "The marketplace lists this repository twice",
  guidance: "Ask the marketplace's creator to fix its list.",
  agentGuidance: ({ url }) =>
    `${url} is in marketplace.json's quarks more than once; its first entry shows the quark.`,
}) {}

/** A list's entry whose repository isn't one quark: a list names quarks, never
 * another marketplace. */
class EntryNotAQuark extends matterFailure<EntryNotAQuark>()("MARKETPLACE_ENTRY_NOT_A_QUARK", {
  fields: { url: Schema.String },
  message: "The repository the marketplace lists here isn't a quark",
  guidance: "Ask the marketplace's creator to fix its list.",
  agentGuidance: ({ url }) =>
    `${url} has no quark.json at its root. Each repository a list names is one quark, never another marketplace.`,
}) {}

/** The marketplace's own name, line and icon, when it has them, and the
 * repositories it names when it is a list. */
const headerOf = (snapshot: Snapshot, layout: ReturnType<typeof marketplaceLayout>) =>
  Effect.gen(function* () {
    const icon = layout.icon
      ? {
          icon: dataUrl(
            yield* snapshot.read(layout.icon, MARKETPLACE_LIMITS.iconBytes),
            "image/svg+xml",
          ),
        }
      : {};
    if (!layout.manifest) return { header: icon };
    const text = yield* snapshot.read(layout.manifest, MARKETPLACE_LIMITS.textBytes);
    const parsed = parseMarketplaceManifest(text.toString("utf8"));
    if (!parsed.ok && "newer" in parsed) return yield* new MarketplaceNeedsNewerMatter({});
    if (!parsed.ok) return { header: { ...icon, problem: parsed.problem } };
    const { quarks: list, ...named } = parsed.value;
    const header: Found["header"] = { ...named, ...icon };
    return list ? { header, list } : { header };
  });
