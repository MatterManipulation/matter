import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { PageUpdatesView } from "../contract/channels.ts";
import type { Handoff } from "../contract/desk.ts";
import type { DeskGone } from "../door/desk.ts";
import type { Unsaved } from "../home/file.ts";
import { HomeFiles } from "../home/home-files.ts";
import { readTestBuilds, writeTestBuilds } from "../home/test-builds.ts";
import { Poller } from "../sdk/backend/services.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { compareVersions, isVersion } from "../sdk/date-version.ts";
import { failureAccount } from "../sdk/errors.ts";
import type { UpdateReady } from "../sdk/updates.ts";
import { markBadInApp, removeInApp } from "./app-files.ts";
import {
  appFolder,
  codeComplete,
  installerFolder,
  manifestFile,
  placedInstallers,
  placedVersions,
  readManifestText,
  readStart,
  versionFolder,
} from "./app-folder.ts";
import {
  type Checking,
  check,
  installerOpensHome,
  type State,
  type UpdatesConfig,
  unfitHere,
} from "./check.ts";
import { type FileFailed, files, reads } from "./disk.ts";
import { stagedInstaller } from "./installer.ts";
import { manifestChannel } from "./manifest.ts";

/** How long after a check ends the next one runs. */
export const CHECK_EVERY_MS = 60 * 60_000;

export class UpdateChanged extends matterFailure<UpdateChanged>()("UPDATE_CHANGED", {
  fields: { ready: Schema.String, shown: Schema.String },
  message: ({ ready, shown }) => `Matter ${ready} is what's ready now, not ${shown}`,
  guidance: "Choose it again.",
}) {
  // Its words say both: the window and an agent read no more of it.
  get detail() {
    return undefined;
  }
}
export class UpdateNotReady extends matterFailure<UpdateNotReady>()("UPDATE_NOT_READY", {
  message: "No new Matter is ready yet",
}) {}
/** The version ready to restart into doesn't open this home's format as it
 * is on disk, or that can't be read, so the loader wouldn't run it. */
export class UpdateOtherHome extends matterFailure<UpdateOtherHome>()("UPDATE_OTHER_HOME", {
  fields: { version: Schema.String },
  message: ({ version }) => `Matter ${version} can't open this computer's files as they are`,
}) {}

/** Leave test builds stopped before every test build on disk was marked:
 * a migration of the home holds, or a start record couldn't be written.
 * Matter doesn't restart, so it never starts into one. */
export class TestBuildsNotLeft extends matterFailure<TestBuildsNotLeft>()("TEST_BUILDS_NOT_LEFT", {
  fields: { report: Schema.String },
  message: "Matter couldn't leave test builds",
  guidance: "Try again once Matter has restarted.",
}) {}

/** The newer of a version that runs at the next start and an installer. */
function readyNow({ ready, installer }: State): UpdateReady | undefined {
  if (installer && (!ready || compareVersions(installer.version, ready) > 0))
    return { version: installer.version, how: "install" };
  return ready ? { version: ready, how: "restart" } : undefined;
}

/** The placed versions newer than the one running whose start record `fits`,
 * newest last; none when the app folder can't be read. */
function newer(
  { home, loader }: UpdatesConfig,
  fits: (start: ReturnType<typeof readStart>, version: string) => boolean,
): string[] {
  try {
    return placedVersions(home)
      .filter(
        (version) =>
          compareVersions(version, loader.version) > 0 && fits(readStart(home, version), version),
      )
      .sort(compareVersions);
  } catch {
    return [];
  }
}

/** A version placed on disk, newer than this one, that the loader will
 * run: its manifest checks, it may run here by the loader's rule (`unfit`),
 * and it isn't bad. One the loader couldn't be asked about isn't. */
const newestReady = (config: UpdatesConfig) =>
  Effect.gen(function* () {
    const candidates = newer(
      config,
      (start) => start !== "unreadable" && start?.state !== "bad",
    ).reverse();
    for (const version of candidates) {
      if (!codeComplete(config.home, version)) continue;
      const runs = yield* Effect.try(() =>
        readFileSync(manifestFile(config.home, version), "utf8"),
      ).pipe(
        Effect.flatMap(config.verify),
        Effect.flatMap((manifest) =>
          manifest.version === version
            ? Effect.map(unfitHere(config, manifest), (why) => why === undefined)
            : Effect.succeed(false),
        ),
        Effect.orElseSucceed(() => false),
      );
      if (runs) return version;
    }
    return undefined;
  });

/** Whether the manifest `version` was placed with is a test build's, by its
 * signed channel: read unverified, so it only ever keeps or quiets. */
const placedTest = (home: string, version: string) =>
  manifestChannel(readManifestText(home, version) ?? "") === "test";

/** The newest version newer than this one marked bad, if any: a test build
 * left behind (`following` off) is no version that didn't start. */
const newestBad = (config: UpdatesConfig, following: boolean) =>
  newer(
    config,
    (start, version) =>
      start !== "unreadable" &&
      start?.state === "bad" &&
      (following || !placedTest(config.home, version)),
  ).at(-1);

/** The version running and the one before it stay; older ones, and what
 * an unpack a crash cut short left, go. When the one before is a test
 * build, the newest Stable one before it stays too, which Leave test builds
 * falls back to. A newer one marked bad stays, so it isn't downloaded
 * again. A download of a newer one stays to resume. An installer no newer
 * than the code running goes: what it installs runs.
 * While a migration of the home is pending, or its record can't be read,
 * nothing goes: any of it may be what opens or restores the home. */
const keepRecent = Effect.fn("keepRecent")(function* ({ home, loader }: UpdatesConfig) {
  const older = (yield* reads(() => placedVersions(home))).filter(
    (version) => compareVersions(version, loader.version) < 0,
  );
  const good = older
    .filter((version) => {
      const start = readStart(home, version);
      return start !== "unreadable" && start?.state !== "bad";
    })
    .sort(compareVersions);
  const isGoodStart = (version: string) => {
    const start = readStart(home, version);
    return start !== undefined && start !== "unreadable" && start.state === "good";
  };
  const before = good.at(-1);
  const stable =
    before !== undefined && (placedTest(home, before) || !isGoodStart(before))
      ? (good.findLast((version) => !placedTest(home, version) && isGoodStart(version)) ??
        good.findLast((version) => !placedTest(home, version)))
      : undefined;
  for (const version of older)
    if (version !== before && version !== stable)
      yield* removeInApp(home, versionFolder(home, version), "folder");
  for (const version of yield* reads(() => placedInstallers(home)))
    if (compareVersions(version, loader.version) <= 0)
      yield* removeInApp(home, installerFolder(home, version), "folder");
  const entries = yield* Effect.orElseSucceed(
    files(() => readdir(appFolder(home))),
    (): string[] => [],
  );
  for (const entry of entries) {
    if (entry.endsWith(".unpacking"))
      yield* removeInApp(home, join(appFolder(home), entry), "folder");
    const partialOf = entry.endsWith(".partial")
      ? entry.slice(0, -".partial".length).replace(/^installer-/, "")
      : "";
    if (isVersion(partialOf) && compareVersions(partialOf, loader.version) <= 0)
      yield* removeInApp(home, join(appFolder(home), entry), "file");
  }
});

/** Runs `work` in the lane a test build's move into place takes (`Checking`). */
const placing =
  ({ placing: lane }: Checking) =>
  <A, E, R>(work: Effect.Effect<A, E, R>) =>
    lane.withPermits(1)(work);

/** Install's installer: the file, and the size and sha256 it must still have when it opens. */
type Taken = { readonly how: "restart" } | ({ readonly how: "install" } & Handoff);

/** Takes the installer shown, when it is the one ready. */
const takeInstaller = (state: SubscriptionRef.SubscriptionRef<State>, shown: UpdateReady) =>
  Effect.flatten(
    SubscriptionRef.modify(
      state,
      (now): [Effect.Effect<Taken, UpdateChanged | UpdateNotReady>, State] => {
        const ready = readyNow(now);
        const staged = now.installer;
        if (staged && ready?.how === "install" && ready.version === shown.version)
          return [
            Effect.succeed({
              how: "install",
              file: staged.file,
              size: staged.installer.size,
              sha256: staged.installer.sha256,
            }),
            { ...now, pinned: staged },
          ];
        const refusal = ready
          ? new UpdateChanged({ ready: ready.version, shown: shown.version })
          : new UpdateNotReady();
        return [Effect.fail(refusal), now];
      },
    ),
  );

/**
 * Matter's own updates, in the server: each check reads `latest.json` from
 * the site, has the loader check its signature (a call of the desk, as only
 * the loader holds the release keys), and downloads the archive in the
 * background to `<home>/app/<version>.partial`, resumed from what an earlier
 * one left; its size and sha256 are checked against the manifest, and it is unpacked to a
 * folder of its own that moves into place whole with its manifest
 * (`check.ts`). The loader runs it at the next start. A version built for
 * another Electron comes as its platform's installer instead, kept checked
 * with its manifest for Install to open (`installer.ts`).
 *
 * Nothing is read, checked or removed until Matter has started well, when
 * the desk that asks the loader is there: what is ready to run at the next
 * start is read then too. From then a
 * check runs an hour after each one ends, in this service's scope: its end,
 * as Matter quits, stops a download where it is, to resume next time, and
 * an unpack, done again from the download kept at the next check.
 */
export class Updates extends Context.Service<
  Updates,
  {
    readonly view: Effect.Effect<PageUpdatesView>;
    /** The view now, then each one after it. */
    readonly views: Stream.Stream<PageUpdatesView>;
    /** Matter's window has connected and its quarks are loading: older
     * versions may go, and checks begin. */
    readonly startedWell: Effect.Effect<void>;
    /** Joins the check that runs, or starts one, and ends when it has: how
     * it went is the view's. One asked before Matter has started well waits
     * for that, and one asked as Matter quits ends at once. */
    readonly checkNow: Effect.Effect<void>;
    /** Takes the update the person saw. Restart compares nothing: Matter
     * starts again and the loader runs the newest checked version it has, as
     * quitting and opening it would. Install pins the exact installer shown,
     * refused, UPDATE_CHANGED, when that isn't the one ready: no check
     * replaces or removes a pinned installer, and it is the file to open,
     * with the size and sha256 Matter's end checks it against once more. One
     * that no longer checks then isn't opened, and the next start, finding
     * it doesn't check, removes it. One whose code no longer opens this home
     * as it is on disk is refused, UPDATE_OTHER_HOME, before it is pinned. */
    readonly take: (
      shown: UpdateReady,
    ) => Effect.Effect<Taken, UpdateChanged | UpdateNotReady | UpdateOtherHome>;
    /** The release this Matter runs, which orders it among others: none for
     * a development run or a checkout's, whose version is the hour it started. */
    readonly release: string | undefined;
    /** Whether a restart now runs exactly `version`: it is the update ready,
     * one that restarts, and its checked manifest may run here by the
     * loader's rule (`unfit`), on this home's format as it is on disk.
     * Refused UPDATE_CHANGED, UPDATE_NOT_READY or UPDATE_OTHER_HOME
     * otherwise: nothing is stopped for a version the loader wouldn't run. */
    readonly restartsInto: (
      version: string,
    ) => Effect.Effect<void, UpdateChanged | UpdateNotReady | UpdateOtherHome>;
    /** Stops following test builds and marks every test build on disk bad,
     * the version running among them, so the next start runs the newest
     * Stable version there is. Refused, TEST_BUILDS_NOT_LEFT, while a
     * migration of the home holds; the caller restarts only once it is done. */
    readonly leaveTestBuilds: Effect.Effect<void, Unsaved | TestBuildsNotLeft | DeskGone>;
  }
>()("@matter/Updates") {
  static readonly layer = (config: UpdatesConfig) => Layer.effect(Updates, make(config));

  /** A Matter that takes no updates: a development run, a build without a
   * release keys, or a machine no release is made for. `released` says
   * whether `version` is a release's. */
  static readonly layerOff = (version: string, released: boolean) => {
    const view: PageUpdatesView = { version, status: { kind: "off" } };
    return Layer.succeed(Updates, {
      view: Effect.succeed(view),
      views: Stream.succeed(view),
      startedWell: Effect.void,
      checkNow: Effect.void,
      take: () => Effect.fail(new UpdateNotReady()),
      release: released ? version : undefined,
      restartsInto: () => Effect.fail(new UpdateNotReady()),
      leaveTestBuilds: Effect.fail(
        new TestBuildsNotLeft({ report: "This Matter takes no updates" }),
      ),
    });
  };
}

const make = Effect.fn("Updates.make")(function* (config: UpdatesConfig) {
  const poller = yield* Poller;
  const scope = yield* Effect.scope;
  const homeFiles = Option.getOrUndefined(yield* Effect.serviceOption(HomeFiles));
  const following = yield* readTestBuilds(config.home);
  // Read once: only the loader marks a version bad, as Matter starts, and
  // Leave test builds, which restarts it.
  const didntStart = newestBad(config, following);
  const state = yield* SubscriptionRef.make<State>({
    status: { kind: "checking" },
    ready: undefined,
    installer: undefined,
    pinned: undefined,
    feedStale: false,
    testBuilds: { following, runningTest: false },
  });
  const checking: Checking = {
    ...config,
    state,
    placing: yield* Semaphore.make(1),
    homeFiles,
  };
  const viewOf = (now: State): PageUpdatesView => {
    const ready = readyNow(now);
    const { testBuilds } = now;
    return {
      version: config.loader.version,
      status: now.status,
      ...(ready ? { ready } : {}),
      ...(didntStart ? { didntStart } : {}),
      ...(now.feedStale ? { feedStale: true as const } : {}),
      ...(testBuilds.following || testBuilds.runningTest ? { testBuilds } : {}),
    };
  };
  /** Whether `version`'s placed manifest checks and is a test build's. */
  const verifiedTest = (version: string) =>
    Effect.gen(function* () {
      const text = readManifestText(config.home, version);
      if (text === undefined || manifestChannel(text) !== "test") return false;
      const manifest = yield* Effect.catchTag(config.verify(text), "UPDATE_UNTRUSTED", () =>
        Effect.succeed(undefined),
      );
      return manifest?.version === version;
    });

  const started = yield* Deferred.make<void>();
  const paced = yield* Deferred.make<Effect.Effect<void>>();
  yield* Effect.gen(function* () {
    yield* Deferred.await(started);
    yield* Effect.catch(keepRecent(config), ({ cause }) =>
      Effect.log(`Removing older versions of Matter failed: ${failureAccount(cause)}`),
    );
    // Asked of the loader through the desk, which a good start has.
    const ready = yield* newestReady(config);
    const runningTest = yield* verifiedTest(config.loader.version).pipe(
      Effect.orElseSucceed(() => false),
    );
    const { home, loader, verify, platform, site } = config;
    const installer = yield* stagedInstaller({
      home,
      loader,
      verify,
      platform,
      site: site.address,
      opensHome: (manifest) => installerOpensHome(config, manifest),
    }).pipe(Effect.orElseSucceed(() => undefined));
    yield* SubscriptionRef.update(state, (now) => ({
      ...now,
      installer,
      ready,
      testBuilds: { ...now.testBuilds, runningTest },
    }));
    // Told through the view: a check runs whichever windows are on screen.
    const checkNow = yield* poller.every(CHECK_EVERY_MS, check(checking), () => Effect.void);
    yield* Deferred.succeed(paced, checkNow);
  }).pipe(Effect.forkScoped);

  return {
    view: Effect.map(SubscriptionRef.get(state), viewOf),
    views: Stream.map(SubscriptionRef.changes(state), viewOf),
    startedWell: Effect.asVoid(Deferred.succeed(started, undefined)),
    // In this service's scope, whoever asked, the wait for the good start
    // too: its end stops both, and the asker's stops neither.
    checkNow: Deferred.await(paced).pipe(
      Effect.flatten,
      Effect.forkIn(scope),
      Effect.flatMap(Fiber.await),
      Effect.asVoid,
    ),
    take: (shown: UpdateReady) =>
      shown.how === "restart"
        ? Effect.succeed<Taken>({ how: "restart" })
        : Effect.gen(function* () {
            // The same check as when it was offered, by the home as it is now.
            const staged = (yield* SubscriptionRef.get(state)).installer;
            if (staged?.version === shown.version)
              if (!(yield* installerOpensHome(config, staged.manifest))) {
                // Refused, it is offered no more.
                yield* SubscriptionRef.update(state, (now) =>
                  now.installer === staged ? { ...now, installer: undefined } : now,
                );
                return yield* new UpdateOtherHome({ version: shown.version });
              }
            return yield* takeInstaller(state, shown);
          }),
    release: config.loader.version,
    restartsInto: (version: string) =>
      Effect.gen(function* () {
        const ready = readyNow(yield* SubscriptionRef.get(state));
        if (!ready) return yield* new UpdateNotReady();
        if (ready.how !== "restart" || ready.version !== version)
          return yield* new UpdateChanged({ ready: ready.version, shown: version });
        // Read and checked again as the loader will, by its rule.
        if (!codeComplete(config.home, version)) return yield* new UpdateNotReady();
        const manifest = yield* Effect.try(() =>
          readFileSync(manifestFile(config.home, version), "utf8"),
        ).pipe(
          Effect.flatMap(config.verify),
          Effect.catch(() => Effect.fail(new UpdateNotReady())),
        );
        const why = yield* unfitHere(config, manifest);
        if (why === "homeOlder" || why === "homeNewer" || why === "unreadable")
          return yield* new UpdateOtherHome({ version });
        if (why) return yield* new UpdateNotReady();
      }),
    leaveTestBuilds: Effect.gen(function* () {
      const { home } = config;
      // In the lane a test build's move into place takes: mark every placed
      // test build bad before writing following off, so a failed mark (e.g.
      // migration hold) leaves the action visible and retryable.
      yield* Effect.gen(function* () {
        for (const version of yield* reads(() => placedVersions(home)))
          if (yield* verifiedTest(version)) yield* markBadInApp(home, version);
        yield* writeTestBuilds(home, false, homeFiles);
        const ready = yield* newestReady(config);
        yield* SubscriptionRef.update(state, (now) => ({
          ...now,
          ready,
          testBuilds: { ...now.testBuilds, following: false },
        }));
      }).pipe(
        placing(checking),
        Effect.catchTag("FileFailed", (failed: FileFailed) =>
          Effect.fail(new TestBuildsNotLeft({ report: failureAccount(failed.cause) })),
        ),
      );
      // A test build's download under way, which can't be told from a Stable
      // one's, goes too and starts over at the next check.
      const entries = yield* Effect.orElseSucceed(
        files(() => readdir(appFolder(home))),
        (): string[] => [],
      );
      for (const entry of entries)
        if (entry.endsWith(".partial") && !entry.startsWith("installer-"))
          yield* Effect.catch(
            removeInApp(home, join(appFolder(home), entry), "file"),
            ({ cause }) => Effect.log(`Removing ${entry} failed: ${failureAccount(cause)}`),
          );
    }),
  };
});
