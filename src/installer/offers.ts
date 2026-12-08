import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Marketplace } from "../home/marketplaces.ts";
import { type GitFields, type InstalledQuark, sourceFollows } from "../home/registry.ts";
import { QUARK_FILE } from "../sdk/build/source-manifest.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import { kitStanding } from "../sdk/kit-version.ts";
import { MARKETPLACE_LIMITS } from "../sdk/marketplace.ts";
import { EntryPinMismatch, FolderGone, QuarkUnlisted } from "./failures.ts";
import type { InstallerHost } from "./host.ts";
import { type ListPins, pinInList, resolveListPins } from "./list-pins.ts";
import type { ReadFailure, Repositories, Snapshot } from "./repositories.ts";
import type { ResolvedRef } from "./sources.ts";
import type { InstallerStatus, QuarkUpdate } from "./status.ts";

/** Failures that say a host wasn't reached, not what it holds. */
const OUT_OF_REACH: ReadonlySet<string> = new Set([
  "GIT_NETWORK",
  "GIT_TIMEOUT",
  "SITE_UNREACHABLE",
]);

interface Reading {
  readonly status: SubscriptionRef.SubscriptionRef<InstallerStatus>;
  readonly host: InstallerHost["Service"];
  readonly repositories: Repositories["Service"];
}

/**
 * The update check: each installed Git quark's branch read again, a changed
 * quark's original too, and what it found published as the offers. A check
 * asked while one reads joins it. A store while one reads interrupts that
 * read and starts another, so what is published was read after the store,
 * and the check waits for that read: what an install took is never offered.
 */
export const makeOffers = (ctx: Reading) =>
  Effect.gen(function* () {
    /** The read running now, forked into the installer's own scope. */
    const reading = yield* Ref.make(Option.none<Fiber.Fiber<void>>());
    const lasting = yield* Effect.scope;
    /** When the last read ended, by the Clock; none has yet. */
    const readAt = yield* Ref.make<number | undefined>(undefined);
    const publish = Effect.gen(function* () {
      const offers = yield* readOffers(ctx);
      yield* SubscriptionRef.update(ctx.status, (now) => ({ ...now, offers }));
      yield* Ref.set(readAt, yield* Clock.currentTimeMillis);
    });
    const running = Effect.map(
      Ref.get(reading),
      Option.filter((fiber) => fiber.pollUnsafe() === undefined),
    );
    const start = Effect.uninterruptible(
      Effect.tap(Effect.forkIn(publish, lasting), (fiber) => Ref.set(reading, Option.some(fiber))),
    );
    /** Waits for `fiber`, and for any read a store put in its place. */
    const awaitRead = (fiber: Fiber.Fiber<void>): Effect.Effect<void> =>
      Effect.gen(function* () {
        const exit = yield* Fiber.await(fiber);
        if (Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)) return;
        const next = yield* Ref.get(reading);
        if (Option.isSome(next) && next.value !== fiber) yield* awaitRead(next.value);
      });
    const check = Effect.gen(function* () {
      const now = yield* running;
      yield* awaitRead(Option.isSome(now) ? now.value : yield* start);
    });
    return {
      check,
      /** `check`, unless a read ended less than `ms` milliseconds ago, as for
       * a window that asks each time it comes into view. */
      fresh: (ms: number) =>
        Effect.gen(function* () {
          const at = yield* Ref.get(readAt);
          const busy = Option.isSome(yield* running);
          if (!busy && at !== undefined && (yield* Clock.currentTimeMillis) - at < ms) return;
          yield* check;
        }),
      stored: Effect.uninterruptible(
        Effect.gen(function* () {
          const now = yield* running;
          if (Option.isNone(now)) return;
          yield* start;
          yield* Fiber.interrupt(now.value);
        }),
      ),
    };
  });

/** What every installed Git quark's source offers now. */
const readOffers = ({ status, host, repositories }: Reading) =>
  Effect.gen(function* () {
    const installed = yield* host.installed;
    const known = (yield* SubscriptionRef.get(status)).offers;
    // Each repository and branch, and each third-party marketplace list, is
    // read once, however many quarks come from it.
    const keyOf = (source: { readonly url: string; readonly ref?: string }) =>
      JSON.stringify([source.url, source.ref ?? null]);
    const listKeyOf = (list: Marketplace) => JSON.stringify([list.url, list.ref ?? null]);
    const sources = new Map<string, { readonly url: string; readonly ref?: string }>();
    const lists = new Map<string, Marketplace>();
    for (const quark of installed) {
      const followed = followedBy(quark);
      if (!followed) continue;
      const target = sourceFollows(followed);
      if (target.kind === "list") lists.set(listKeyOf(target.list), target.list);
      else {
        const direct =
          target.kind === "ref" ? { url: followed.url, ref: target.ref } : { url: followed.url };
        sources.set(keyOf(direct), direct);
      }
    }
    const [headEntries, listEntries] = yield* Effect.all(
      [
        Effect.forEach(
          [...sources],
          ([key, source]) =>
            Effect.map(Effect.exit(repositories.resolve(source)), (exit) => [key, exit] as const),
          { concurrency: "unbounded" },
        ),
        Effect.forEach(
          [...lists],
          ([key, list]) =>
            Effect.map(
              Effect.exit(resolveListPins(repositories, list, { skipPinned: true })),
              (exit) => [key, exit] as const,
            ),
          { concurrency: "unbounded" },
        ),
      ],
      { concurrency: 2 },
    );
    const heads = new Map(headEntries);
    const listReads = new Map(listEntries);
    const resolved = (source: { readonly url: string; readonly ref?: string }) =>
      heads.get(keyOf(source)) ?? repositories.resolve(source);
    const listRead = (list: Marketplace) =>
      listReads.get(listKeyOf(list)) ?? resolveListPins(repositories, list, { skipPinned: true });
    const found = yield* Effect.forEach(
      installed,
      (quark) =>
        offerFor(repositories, quark, resolved, listRead).pipe(
          Effect.catch((error) => {
            const problem = problemOf(error);
            // A host out of reach says nothing about an update an earlier check
            // found: it still waits. Anything else, as its folder or branch gone, is news.
            const before = known.get(quark.manifest.id);
            return Effect.succeed(
              problem.code && OUT_OF_REACH.has(problem.code) && before && !("problem" in before)
                ? before
                : ({ problem } satisfies QuarkUpdate),
            );
          }),
          Effect.map((offer) => [quark.manifest.id, offer] as const),
        ),
      { concurrency: "unbounded" },
    );
    return new Map(
      found.flatMap(([id, offer]) => (offer === undefined ? [] : [[id, offer] as const])),
    );
  });

/** What a quark follows for its updates: a quark from Git, its source; a
 * changed quark, what it was made from; any other, nothing. */
const followedBy = (quark: InstalledQuark): GitFields | undefined =>
  quark.source.kind === "git"
    ? quark.source
    : quark.source.kind === "folder"
      ? quark.source.upstream
      : undefined;

/** What `quark`'s source offers: a quark from Git follows its source; a
 * changed quark, what it was made from, whose update is brought in by
 * Matter's agent, never installed over the person's change. */
const offerFor = (
  repositories: Repositories["Service"],
  quark: InstalledQuark,
  resolved: (source: {
    readonly url: string;
    readonly ref?: string;
  }) => Effect.Effect<ResolvedRef, ReadFailure>,
  listRead: (
    list: Marketplace,
  ) => Effect.Effect<ListPins, Effect.Error<ReturnType<typeof resolveListPins>>>,
) =>
  Effect.gen(function* () {
    const followed = followedBy(quark);
    if (!followed) return undefined;
    const target = sourceFollows(followed);
    if (target.kind === "list") {
      const read = yield* listRead(target.list);
      if (read.pinned) return undefined;
      const pin = yield* pinInList(read.entries, target.list, {
        url: followed.url,
        ...(followed.path === undefined ? {} : { path: followed.path }),
        title: quark.manifest.title,
      });
      if (pin.tree === followed.tree) return undefined;
      if (kitStanding({ kit: pin.kit }) === "newer")
        return { newer: { version: "" } } satisfies QuarkUpdate;
      const snapshot = yield* repositories.at(
        { url: followed.url, ref: pin.commit },
        { ref: pin.commit, commit: pin.commit, pinned: true },
      );
      const tree = yield* snapshot.tree(followed.path);
      if (tree === undefined)
        return yield* Effect.fail(
          new FolderGone({
            title: quark.manifest.title,
            ...(followed.path === undefined ? {} : { path: followed.path }),
            url: followed.url,
          }),
        );
      if (tree !== pin.tree)
        return yield* Effect.fail(
          new EntryPinMismatch({ url: followed.url, commit: pin.commit, tree: pin.tree }),
        );
      const at = yield* standingAt(snapshot, followed.path);
      if (at.newer) return { newer: { version: at.version ?? "" } } satisfies QuarkUpdate;
      return (
        quark.source.kind === "folder"
          ? {
              upstream: {
                commit: pin.commit,
                tree,
                version: at.version ?? "",
                title: at.title ?? quark.manifest.title,
              },
            }
          : { commit: pin.commit, version: at.version ?? "" }
      ) satisfies QuarkUpdate;
    }
    const direct =
      target.kind === "ref" ? { url: followed.url, ref: target.ref } : { url: followed.url };
    const now = yield* resolved(direct).pipe(
      // One of Matter's own its listing no longer pins: nothing to update it to.
      Effect.catchIf(
        (error) => isCodedFailure(error) && error.code === "SITE_REPOSITORY_UNKNOWN",
        () => Effect.fail(new QuarkUnlisted({ title: quark.manifest.title })),
      ),
      // A test branch left installed after test builds were turned off stays put
      // without reaching Git until the person switches back to Matter's marketplace.
      Effect.catchIf(
        (error) =>
          target.kind === "ref" && isCodedFailure(error) && error.code === "SITE_REF_UNAVAILABLE",
        () => Effect.succeed(undefined),
      ),
    );
    if (!now || now.pinned || now.commit === followed.commit) return undefined;
    const snapshot = yield* repositories.at(direct, now);
    const tree = yield* snapshot.tree(followed.path);
    if (tree === undefined)
      return yield* Effect.fail(
        new FolderGone({
          title: quark.manifest.title,
          ...(followed.path === undefined ? {} : { path: followed.path }),
          url: followed.url,
        }),
      );
    if (tree === followed.tree) return undefined;
    // The official marketplace's listing says it with no file read.
    const at: Standing = snapshot.listed
      ? {
          newer: kitStanding({ kit: snapshot.listed.kit }) === "newer",
          version: snapshot.listed.version,
          title: snapshot.listed.title,
        }
      : yield* standingAt(snapshot, followed.path);
    // One written for a newer kit than this Matter's is no update it can
    // take: the quark keeps running as it is, and says so.
    if (at.newer) return { newer: { version: at.version ?? "" } } satisfies QuarkUpdate;
    return (
      quark.source.kind === "folder"
        ? {
            upstream: {
              commit: now.commit,
              tree,
              version: at.version ?? "",
              title: at.title ?? quark.manifest.title,
            },
          }
        : { commit: now.commit, version: at.version ?? "" }
    ) satisfies QuarkUpdate;
  });

interface Standing {
  newer: boolean;
  version?: string;
  title?: string;
}

/** The quark in `path` of `snapshot` (the root when absent): its version,
 * and whether it is written for a newer kit than this Matter's. One whose
 * quark.json can't be read is neither: its review says what's wrong with it. */
const standingAt = (snapshot: Snapshot, path: string | undefined) =>
  snapshot
    .read(path === undefined ? QUARK_FILE : `${path}/${QUARK_FILE}`, MARKETPLACE_LIMITS.textBytes)
    .pipe(
      Effect.map((bytes): Standing => {
        let raw: unknown;
        try {
          raw = JSON.parse(bytes.toString("utf8"));
        } catch {
          return { newer: false };
        }
        const field = (key: string) => {
          const value =
            raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : undefined;
          return typeof value === "string" ? value : undefined;
        };
        const version = field("version");
        const title = field("title");
        return {
          newer: kitStanding(raw) === "newer",
          ...(version ? { version } : {}),
          ...(title ? { title } : {}),
        };
      }),
      Effect.catch(() => Effect.succeed<Standing>({ newer: false })),
    );
