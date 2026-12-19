import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Connection } from "../door/connection.ts";
import {
  type InstalledQuark,
  type InstallTarget,
  type QuarkSource,
  sourceFollows,
} from "../home/registry.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import type { QuarkReview } from "../sdk/desktop.ts";
import { issuesText } from "../sdk/errors.ts";
import { InvalidInput } from "../sdk/failures.ts";
import { removeTree } from "../sdk/files.ts";
import { newerKitRefusal } from "../sdk/kit-version.ts";
import { buildKeys } from "./build-queue.ts";
import {
  ChangedVersionInstalled,
  CommitHoldsOtherFiles,
  type InstallFailure,
  NoLongerFromGit,
  NothingInstalled,
  Preinstalled,
  SourceHoldsAnother,
  takenFor,
  takenWithoutReplace,
} from "./failures.ts";
import { fetchedReview, type Prepared, type Replaced } from "./fetch.ts";
import { buildAndStore, dropOffer, type Installing, installedAs, stillOver } from "./installs.ts";
import { pinInList, resolveListPins } from "./list-pins.ts";
import { CopiesFolder, writtenOut } from "./quark-files.ts";
import { checkSelfContained, gitSourceInput, readSourceText } from "./sources.ts";
import { attempt } from "./status.ts";

/** A Git source an agent asked to install, fetched, read and waiting for the
 * person's answer while the agent reads `review.folder`, for as long as the
 * scope it was prepared in. `install` builds exactly the commit `review`
 * shows, over `replaces`. */
export interface PreparedInstall {
  review: QuarkReview;
  replaces?: Replaced;
  install: Effect.Effect<QuarkManifest, InstallFailure>;
}

/** Where reviews keep their copies of a commit, read and built: Matter's
 * start empties it (`Installer`), so a crash meanwhile leaves none for good. */
export const reviewCopies = (home: string) => join(home, "cache", "reviews");
const inReviewCopies = <A, E, R>(ctx: Installing, effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CopiesFolder, reviewCopies(ctx.home));

/** A source as an agent or the person typed it, refused by the one reading
 * of a source (`gitSourceInput`) with what is wrong with it. */
const sourceAsked = (raw: unknown) =>
  Effect.try({
    try: () => gitSourceInput(raw),
    catch: (error) =>
      new InvalidInput({
        description: Schema.isSchemaError(error) ? issuesText(error) : String(error),
      }),
  });

/** Keeps a stored Git quark's files, from `files`, the tar a fetch held them
 * in. A cache: one not kept is fetched from its host when it is built again. */
const keep = (ctx: Installing, source: QuarkSource, files: string) =>
  source.kind === "git" ? ctx.repositories.keep(source.tree, files) : Effect.void;

/** Builds a prepared commit in its turn, written again from the copy's own
 * objects into a folder of its own: an edit to the files written to read
 * changes nothing that installs. `replace`: it may replace the quark the
 * review says is taken. */
const installPrepared = (
  ctx: Installing,
  prepared: Prepared,
  { replace = false, by }: { replace?: boolean; by: "person" | "agent" | "updates" },
) =>
  Effect.gen(function* () {
    const { source, reviewed } = prepared;
    const id = reviewed.manifest.id;
    const target: InstallTarget = { id, over: prepared.over };
    const what = {
      quark: id,
      title: reviewed.manifest.title,
      kind: prepared.over === null ? "install" : "update",
      source,
    } as const;
    return yield* ctx.queue.inTurn(yield* buildKeys(id))(
      attempt(
        ctx,
        what,
        by,
        Effect.scoped(
          Effect.gen(function* () {
            // Refused in its turn before it builds, as a second accepted
            // review of what another has since installed would be at the end.
            yield* stillOver(ctx, target, reviewed.manifest.title);
            const fresh = yield* inReviewCopies(
              ctx,
              writtenOut(prepared.files, source.tree, (found) =>
                Effect.die(new Error(`The files held for review are now tree ${found}`)),
              ),
            );
            const { manifest, startFailure } = yield* buildAndStore(ctx, {
              folder: fresh.folder,
              source,
              target,
              read: reviewed,
              // An agent's replace, or the original taking back the person's changed version.
              replacing:
                prepared.taken !== undefined &&
                (replace || prepared.review.returning !== undefined),
              by,
            });
            yield* keep(ctx, source, prepared.files);
            yield* dropOffer(ctx, manifest.id);
            if (startFailure) return yield* Effect.fail(startFailure);
            return manifest;
          }),
        ),
      ),
    );
  });

/**
 * The person's reviews, each a commit fetched into a scope of its own and
 * held by its ID until it is accepted, closed, or the connection that opened
 * it ends. Each of Matter's windows shows its own card, which accepts or
 * closes only its own; an agent's install is prepared in its own scope apart.
 */
export const makeReviews = (ctx: Installing) =>
  Effect.gen(function* () {
    const open = yield* Ref.make<
      ReadonlyMap<string, { prepared: Prepared; scope: Scope.Closeable }>
    >(new Map());
    /** Where installs taken together run, past the request that took them. */
    const lasting = yield* Effect.scope;
    /** Takes reviews out of `open`: nothing that closes reviews reaches them now. */
    const take = (ids: readonly string[], together = false) =>
      Ref.modify(open, (now) => {
        const entries = ids.flatMap((id) => {
          const entry = now.get(id);
          return entry ? [entry] : [];
        });
        // A review can close while the installed set is being read. Claim the
        // whole batch at once, with exactly one result per distinct quark.
        if (
          together &&
          (entries.some(({ prepared }) => prepared.review.taken) ||
            new Set(entries.map(({ prepared }) => prepared.review.quark.id)).size !== ids.length)
        )
          return [[], now];
        const next = new Map(now);
        for (const id of ids) next.delete(id);
        return [entries, next] as const;
      });
    /** The copies of closed reviews that couldn't be deleted, by review:
     * never accepted, and deleted again as each is closed again. */
    const stuck = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
    const unstick = (ids: readonly string[]) =>
      Ref.modify(stuck, (now) => {
        const next = new Map(now);
        for (const id of ids) next.delete(id);
        return [
          ids.flatMap((id) => {
            const root = now.get(id);
            return root === undefined ? [] : [[id, root] as const];
          }),
          next,
        ] as const;
      });
    const stick = (id: string, root: string) =>
      Ref.update(stuck, (now) => new Map(now).set(id, root));
    // Taken and closed as one: an interrupt between would leave a review
    // nobody closes.
    const close = (reviewId?: string) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const ids =
            reviewId === undefined
              ? [...(yield* Ref.get(open)).keys(), ...(yield* Ref.get(stuck)).keys()]
              : [reviewId];
          const taken = yield* take(ids);
          const again = yield* unstick(ids);
          yield* Effect.forEach(
            [
              ...taken.map((entry) =>
                Scope.close(entry.scope, Exit.void).pipe(
                  Effect.onError(() =>
                    stick(entry.prepared.review.id, dirname(entry.prepared.review.folder)),
                  ),
                ),
              ),
              ...again.map(([id, root]) =>
                removeTree(root).pipe(
                  Effect.catch(({ cause }) => Effect.die(cause)),
                  Effect.onError(() => stick(id, root)),
                ),
              ),
            ],
            (closing) => closing,
            { concurrency: "unbounded", discard: true },
          );
        }),
      );
    // Matter's end closes every review.
    yield* Effect.addFinalizer(() => close());
    const hold = (raw: unknown, options?: { readonly expectedTree?: string }) =>
      Effect.gen(function* () {
        const opener = yield* Connection;
        const input = yield* sourceAsked(raw);
        // Its copy is owned by its scope until `open` holds it, never by neither.
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const scope = yield* Scope.make();
            const prepared = yield* restore(
              inReviewCopies(ctx, fetchedReview(ctx, input, options)),
            ).pipe(
              Scope.provide(scope),
              Effect.onError(() => Scope.close(scope, Exit.void)),
            );
            yield* Ref.update(open, (now) =>
              new Map(now).set(prepared.review.id, { prepared, scope }),
            );
            // The connection that opened it closes it as it ends; one accepted
            // or closed by then is closed again harmlessly. A copy that won't
            // go is kept for Matter's end to delete again.
            yield* Scope.addFinalizer(
              opener.scope,
              Effect.catchCause(close(prepared.review.id), (cause) =>
                Effect.logError(
                  "A review's copy couldn't be deleted as the connection that opened it ended",
                  cause,
                ),
              ),
            );
            return prepared.review;
          }),
        );
      });

    return {
      /** Fetches a Git source and reads its quark.json for review. */
      prepare: (raw: unknown) => hold(raw),
      /** Fetches the newest commit of the Git source an installed quark
       * records (or the pin its marketplace list now names), for review as
       * `prepare` does. */
      prepareUpdate: (quarkId: string) =>
        Effect.gen(function* () {
          const quark = yield* installedAs(ctx, quarkId);
          if (quark?.source.kind !== "git")
            return yield* Effect.fail(
              new NoLongerFromGit({
                quark: quarkId,
                ...(quark ? { title: quark.manifest.title } : {}),
              }),
            );
          const { url, path } = quark.source;
          const follows = sourceFollows(quark.source);
          if (follows.kind === "list") {
            const read = yield* resolveListPins(ctx.repositories, follows.list);
            const pin = yield* pinInList(read.entries, follows.list, {
              url,
              ...(path ? { path } : {}),
              title: quark.manifest.title,
            });
            const newer = newerKitRefusal({ kit: pin.kit });
            if (newer) return yield* Effect.fail(newer);
            return yield* hold(
              { url, ref: pin.commit, ...(path ? { path } : {}), list: follows.list },
              { expectedTree: pin.tree },
            );
          }
          if (follows.kind === "official")
            return yield* hold({ url, ...(path ? { path } : {}), list: quark.source.list });
          return yield* hold({ url, ref: follows.ref, ...(path ? { path } : {}) });
        }),
      /** Builds the reviewed commit and installs it. */
      accept: (reviewId: string) =>
        Effect.gen(function* () {
          const entry = (yield* Ref.get(open)).get(reviewId);
          if (!entry) return yield* Effect.fail(new NothingInstalled({ reviewed: "quark" }));
          // An ID installed from elsewhere is refused before anything builds.
          if (entry.prepared.review.taken)
            return yield* Effect.fail(takenFor(entry.prepared.review.taken));
          // Taken and owned by the install as one; the install itself stays interruptible.
          return yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const [taken] = yield* take([reviewId]);
              if (!taken) return yield* Effect.fail(new NothingInstalled({ reviewed: "quark" }));
              return yield* restore(installPrepared(ctx, taken.prepared, { by: "person" })).pipe(
                Effect.ensuring(Scope.close(taken.scope, Exit.void)),
              );
            }),
          );
        }),
      /**
       * Takes several reviews together, answering one install for each as
       * soon as they start: none starts unless all are open. Each builds in
       * its turn as an accepted review does, after any provider among them
       * has ended, so it builds against what that provider now offers.
       * Providers are the ones each quark names now, since a source declares
       * its own only in code its build runs: one an update adds may build out
       * of order, fail, and be taken again. One that failed stops nothing.
       */
      acceptUpdates: (reviewIds: readonly string[]) =>
        Effect.gen(function* () {
          const installed = yield* ctx.host.installed;
          // From the take until each install is forked, the reviews have no
          // owner but this: an interrupt between would leave them open and
          // their quarks taken. The installs themselves stay interruptible.
          return yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const taken = yield* take(reviewIds, true);
              if (!taken.length)
                return yield* Effect.fail(new NothingInstalled({ reviewed: "updates" }));
              const quarks = taken.map(({ prepared }) => prepared.reviewed.manifest.id);
              // Their updates are on their way: none is offered meanwhile.
              yield* SubscriptionRef.update(ctx.status, (status) => ({
                ...status,
                taking: new Set([...status.taking, ...quarks]),
              }));
              const ended = new Map<string, Fiber.Fiber<QuarkManifest, InstallFailure>>();
              for (const { item, providers } of providersFirst(
                taken,
                ({ prepared }) => prepared.reviewed.manifest.id,
                ({ prepared }) => providersNamed(installed, prepared.reviewed.manifest.id),
              )) {
                const quark = item.prepared.reviewed.manifest.id;
                const waits = providers.flatMap((provider) => {
                  const fiber = ended.get(provider);
                  return fiber ? [fiber] : [];
                });
                const fiber = yield* restore(
                  Effect.forEach(waits, Fiber.await, { discard: true }).pipe(
                    Effect.andThen(installPrepared(ctx, item.prepared, { by: "updates" })),
                  ),
                ).pipe(
                  Effect.ensuring(
                    Effect.andThen(
                      SubscriptionRef.update(ctx.status, (status) => ({
                        ...status,
                        taking: new Set([...status.taking].filter((each) => each !== quark)),
                      })),
                      Scope.close(item.scope, Exit.void),
                    ),
                  ),
                  Effect.forkIn(lasting),
                );
                ended.set(quark, fiber);
              }
              // The sheet matches each result to the review it sent, even
              // when the installer had to run a later provider first.
              return quarks.map((quark) => {
                const fiber = ended.get(quark);
                if (!fiber) throw new Error(`No install for ${quark}`);
                return Fiber.join(fiber);
              });
            }),
          );
        }),
      close,
      /** Fetches a Git source an agent asked to install, for the person to
       * accept on `review`, in the caller's scope. An ID installed from
       * another source is refused here, before the person is asked, unless
       * the install replaces it; one Matter comes with is refused even then. */
      prepareInstall: (raw: unknown, { replace = false }: { replace?: boolean } = {}) =>
        Effect.gen(function* () {
          const prepared = yield* inReviewCopies(ctx, fetchedReview(ctx, yield* sourceAsked(raw)));
          const { taken, returning } = prepared.review;
          // An agent takes back the original over the person's changed version
          // only with `replace`, as it takes over any ID installed from elsewhere.
          if (returning && !replace)
            return yield* Effect.fail(
              new ChangedVersionInstalled({ title: prepared.review.quark.title }),
            );
          if (taken && (!replace || taken.code === "QUARK_COMES_WITH_MATTER"))
            return yield* Effect.fail(
              taken.code === "QUARK_COMES_WITH_MATTER"
                ? takenFor(taken)
                : takenWithoutReplace(taken),
            );
          return {
            review: prepared.review,
            ...(prepared.taken ? { replaces: prepared.taken } : {}),
            install: installPrepared(ctx, prepared, { replace, by: "agent" }),
          } satisfies PreparedInstall;
        }),
    };
  });

/** The providers a quark names now, by its installed manifest. */
const providersNamed = (installed: readonly InstalledQuark[], quarkId: string) =>
  Object.keys(
    installed.find((each) => each.manifest.id === quarkId)?.manifest.optionalDependencies ?? {},
  );

/**
 * Builds an installed quark again from the source it records, as Matter
 * builds what it installs: its folder as it is now, or exactly the files its
 * Git source names, which must still be that quark. It keeps its
 * installation, as an update does, and is refused if the quark changed
 * meanwhile. For a package another Matter's kit built. One that comes with
 * Matter is refused: the next start installs the package it ships.
 */
export const rebuild = (ctx: Installing, quark: InstalledQuark) =>
  Effect.gen(function* () {
    const { source } = quark;
    const { title, id } = quark.manifest;
    if (source.kind === "matter") return yield* Effect.fail(new Preinstalled({ title }));
    const target: InstallTarget = {
      id,
      over: { installation: quark.installation, revision: quark.revision },
    };
    const from = (folder: string) =>
      Effect.gen(function* () {
        const read = yield* readSourceText(folder);
        if (read.manifest.id !== id)
          return yield* Effect.fail(
            new SourceHoldsAnother({ folder, found: read.manifest.id, asked: id, title }),
          );
        return yield* buildAndStore(ctx, {
          folder,
          source,
          target,
          read,
          replacing: false,
          by: "matter",
        });
      });
    const keys = yield* buildKeys(id, source.kind === "folder" ? source.path : undefined);
    return yield* ctx.queue.inTurn(keys)(
      attempt(
        ctx,
        { quark: id, title, kind: "rebuild", source },
        "matter",
        Effect.gen(function* () {
          // The person's own install of it since, while this waited, is theirs.
          yield* stillOver(ctx, target, title);
          if (source.kind === "folder") {
            const { manifest, startFailure } = yield* from(source.path);
            if (startFailure) return yield* Effect.fail(startFailure);
            return manifest;
          }
          // The files its tree names, from what Matter keeps when it keeps
          // them, else the commit it records, from its host.
          return yield* Effect.scoped(
            Effect.gen(function* () {
              const fetched = yield* ctx.repositories.installed(source);
              if (fetched.tree !== source.tree)
                return yield* Effect.fail(new CommitHoldsOtherFiles({ title }));
              yield* checkSelfContained(fetched.folder);
              const { manifest, startFailure } = yield* from(fetched.folder);
              yield* keep(ctx, source, fetched.files);
              if (startFailure) return yield* Effect.fail(startFailure);
              return manifest;
            }),
          );
        }),
      ),
    );
  });

/**
 * `items` so each comes after the providers it names among them, with those
 * providers' IDs. Quarks that need each other can't be ordered: the first left
 * goes first, naming only the providers already placed, so nothing waits on
 * something that waits on it.
 */
export function providersFirst<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  providersOf: (item: T) => readonly string[],
): { item: T; providers: string[] }[] {
  const ids = new Set(items.map(idOf));
  const placed = new Set<string>();
  const ordered: { item: T; providers: string[] }[] = [];
  const left = [...items];
  while (left.length) {
    const needs = (item: T) => providersOf(item).filter((id) => id !== idOf(item) && ids.has(id));
    const ready = left.findIndex((item) => needs(item).every((id) => placed.has(id)));
    const [item] = left.splice(ready === -1 ? 0 : ready, 1) as [T];
    ordered.push({ item, providers: needs(item).filter((id) => placed.has(id)) });
    placed.add(idOf(item));
  }
  return ordered;
}
