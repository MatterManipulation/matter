import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type { Connection } from "../door/connection.ts";
import { Home } from "../home/home.ts";
import { Permissions } from "../home/permissions.ts";
import { type InstalledQuark, InstalledQuarks } from "../home/registry.ts";
import { ProcessLedger } from "../owned-process.ts";
import { Poller } from "../sdk/backend/services.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import type { QuarkReview } from "../sdk/desktop.ts";
import type { InvalidInput } from "../sdk/failures.ts";
import { removeTree } from "../sdk/files.ts";
import { BUILD_SLOTS } from "./build.ts";
import { makeBuildQueue } from "./build-queue.ts";
import type { FileChanges } from "./changed-quarks.ts";
import type { FetchFailure, InstallFailure } from "./failures.ts";
import { type PreparedFolder, prepareFolder } from "./folders.ts";
import { InstallerHost, type StoredPackage } from "./host.ts";
import { cancel, type Installing } from "./installs.ts";
import { makeOffers } from "./offers.ts";
import { Repositories } from "./repositories.ts";
import { makeReviews, type PreparedInstall, rebuild, reviewCopies } from "./reviews.ts";
import { InstallProgress } from "./status.ts";
import { writeSource, writeUpstream } from "./upstream.ts";

/** How often installed quarks' sources are read for updates. */
const CHECK_EVERY = Duration.hours(1);

/**
 * Installs quarks from their source, from Git or a local folder; both build
 * the same way, with Matter's own kit. A review (`prepare`, the person's, or
 * `prepareInstall`, an agent's, which the person confirms) resolves a Git ref
 * to a commit, fetches it into a copy of its own, and reads its quark.json;
 * nothing of it runs, and an agent may read the copy's files meanwhile.
 * Accepting builds that same commit, installing its npm packages first, and
 * stores the package bound to the installed entry the review compared
 * against. Builds take turns (`makeBuildQueue`); only storing the built
 * package is a change to the quarks Matter runs (`InstallerHost.commit`). A
 * Git quark's files are kept once stored (`Repositories`), so it builds
 * again with no host. Updates are checked on Matter's pace, hourly and as
 * asked (`check`): a quark from Git has one when its folder changed at its
 * branch's newest commit.
 */
export class Installer extends Context.Service<
  Installer,
  {
    /** Reads each installed Git quark's source again, joining a read running. */
    readonly check: Effect.Effect<void>;
    /** `check`, unless a read ended less than `ms` milliseconds ago. */
    readonly checkFresh: (ms: number) => Effect.Effect<void>;
    /** A person's review, held until it is accepted or closed, or the asking
     * connection ends. */
    readonly prepare: (
      raw: unknown,
    ) => Effect.Effect<QuarkReview, FetchFailure | InvalidInput, Connection>;
    readonly prepareUpdate: (
      quarkId: string,
    ) => Effect.Effect<QuarkReview, FetchFailure | InstallFailure | InvalidInput, Connection>;
    readonly accept: (reviewId: string) => Effect.Effect<QuarkManifest, InstallFailure>;
    /** The installs, each answering as it ends, of the reviews taken together. */
    readonly acceptUpdates: (
      reviewIds: readonly string[],
    ) => Effect.Effect<Effect.Effect<QuarkManifest, InstallFailure>[], InstallFailure>;
    /** Closes review `reviewId`, deleting its fetched commit. */
    readonly close: (reviewId: string) => Effect.Effect<void>;
    readonly prepareInstall: (
      raw: unknown,
      options?: { replace?: boolean },
    ) => Effect.Effect<PreparedInstall, FetchFailure | InstallFailure | InvalidInput, Scope.Scope>;
    readonly prepareFolder: (
      path: string,
      options: { by: "person" | "agent"; replace?: boolean; upstream?: string; review?: boolean },
    ) => Effect.Effect<PreparedFolder, InstallFailure, Scope.Scope>;
    readonly rebuild: (quark: InstalledQuark) => Effect.Effect<QuarkManifest, InstallFailure>;
    /** Cancels the build `id` names while it builds; one already storing
     * its package, which then completes, stays as it is. */
    readonly cancel: (buildId: string) => Effect.Effect<void>;
    readonly writeSource: (
      quarkId: string,
      into: string,
    ) => Effect.Effect<{ folder: string }, InstallFailure>;
    readonly writeUpstream: (quarkId: string) => Effect.Effect<
      {
        base: string;
        latest: string;
        update: { commit: string; version: string };
        changes: FileChanges;
      },
      InstallFailure
    >;
  }
>()("@matter/Installer") {
  static readonly layer = Layer.effect(
    Installer,
    Effect.gen(function* () {
      const { status, failureIds } = yield* InstallProgress;
      const host = yield* InstallerHost;
      const repositories = yield* Repositories;
      const offers = yield* makeOffers({ status, host, repositories });
      const home = (yield* Home).path;
      // Copies reviews left as Matter last ended, by a crash or a delete that
      // failed: nothing holds them now.
      yield* removeTree(reviewCopies(home)).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Reviews' copies left as Matter last ended couldn't be deleted", cause),
        ),
      );
      const ctx: Installing = {
        home,
        host,
        quarks: yield* InstalledQuarks,
        permissions: yield* Permissions,
        repositories,
        ledger: yield* ProcessLedger,
        status,
        failureIds,
        queue: yield* makeBuildQueue(BUILD_SLOTS),
        builds: yield* FiberMap.make<string, StoredPackage, InstallFailure>(),
        stored: offers.stored,
        copies: yield* Ref.make<ReadonlySet<string>>(new Set()),
      };
      const reviews = yield* makeReviews(ctx);
      const poller = yield* Poller;
      // A check tells the person what it found, so it runs off screen too.
      const check = yield* poller.every(CHECK_EVERY, offers.check, () => Effect.void);
      return Installer.of({
        check,
        checkFresh: offers.fresh,
        prepare: reviews.prepare,
        prepareUpdate: reviews.prepareUpdate,
        accept: reviews.accept,
        acceptUpdates: reviews.acceptUpdates,
        close: reviews.close,
        prepareInstall: reviews.prepareInstall,
        prepareFolder: (path, options) => prepareFolder(ctx, path, options),
        rebuild: (quark) => rebuild(ctx, quark),
        cancel: (id) => cancel(ctx, id),
        writeSource: (quarkId, into) => writeSource(ctx, quarkId, into),
        writeUpstream: (quarkId) => writeUpstream(ctx, quarkId),
      });
    }),
  );
}
