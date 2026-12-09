import { existsSync } from "node:fs";
import { mkdir, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { addAbortSignal } from "node:stream";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { extract } from "tar";
import type { DeskGone } from "../door/desk.ts";
import type { HomeFiles } from "../home/home-files.ts";
import { readTestBuilds } from "../home/test-builds.ts";
import { readFeedSince, writeFeedSince } from "../home/update-feed.ts";
import type { Platform } from "../platforms.ts";
import { compareVersions } from "../sdk/date-version.ts";
import { failureAccount } from "../sdk/errors.ts";
import type { UpdateStatus } from "../sdk/updates.ts";
import { keptForMigration, removeInApp, renameInApp, writeNewInApp } from "./app-files.ts";
import {
  appFolder,
  codeComplete,
  installerFolder,
  installerPartial,
  partialFile,
  placedInstallers,
  readStart,
  unpackingFolder,
  versionFolder,
} from "./app-folder.ts";
import { checked, diskFull, FileFailed, files, reads } from "./disk.ts";
import {
  answered,
  boundedText,
  download,
  STALL_MS,
  UpdateDownloadFailed,
  unstalled,
} from "./download.ts";
import { readHomeAt, type Unfit, unfit } from "./eligible.ts";
import {
  installerOf,
  keepInstaller,
  type StagedInstaller,
  trusting,
  type Verify,
} from "./installer.ts";
import {
  type ArchiveCheck,
  DOWNLOAD_MAX_BYTES,
  type DownloadUntrusted,
  MANIFEST_MAX_BYTES,
  type Manifest,
  manifestChannel,
  type ReleaseFile,
  untrusted,
} from "./manifest.ts";
import {
  archiveName,
  installerName,
  latestUrl,
  releaseUrl,
  type SiteFetch,
  testArchiveName,
  testUrl,
} from "./site.ts";

/** What Matter's updates are made from: the home they are kept in, the
 * version running, the Electron major it was built for and the version of
 * the loader that runs it, the loader's check of a manifest, asked of the
 * desk, which fails `DeskGone` with no desk to ask, the check of an
 * archive's bytes against a verified manifest's, and the site they come
 * from. */
export interface UpdatesConfig {
  readonly home: string;
  readonly loader: {
    readonly version: string;
    readonly electron: number;
    readonly loaderVersion: number;
  };
  readonly verify: Verify<DeskGone>;
  readonly archiveCheck: (manifest: Manifest) => ArchiveCheck;
  readonly platform: Platform;
  /** Matter's site, or a test's own server. */
  readonly site: { readonly address: string; readonly fetch: SiteFetch };
}

/** Why `manifest`'s code wouldn't run here, by the rule the loader picks
 * with, on this home's format as it is on disk; "unreadable" when that
 * can't be read. */
export const unfitHere = (
  config: UpdatesConfig,
  manifest: Manifest,
): Effect.Effect<Unfit | "unreadable" | undefined> =>
  Effect.try({ try: () => readHomeAt(config.home), catch: () => "unreadable" as const }).pipe(
    Effect.map((home) =>
      home.kind === "format"
        ? unfit(manifest, {
            platform: config.platform,
            electron: config.loader.electron,
            loader: config.loader.loaderVersion,
            home,
          })
        : "unreadable",
    ),
    Effect.catch((unreadable) => Effect.succeed(unreadable)),
  );

/** Whether an installer of `manifest` would open this home as it is: its
 * code may need another Electron or a newer loader, which it brings, but
 * never another home. */
export const installerOpensHome = (config: UpdatesConfig, manifest: Manifest) =>
  Effect.map(
    unfitHere(config, manifest),
    (why) => why === undefined || why === "electron" || why === "loader",
  );

/** Where Matter's updates stand: what its view is read from. */
export interface State {
  readonly status: UpdateStatus;
  /** The newest version on disk that runs at the next start, once one is. */
  readonly ready: string | undefined;
  /** The newest installer on disk, once Matter has started well and found it checks. */
  readonly installer: StagedInstaller | undefined;
  /** The installer Install took: no check replaces or removes it now. */
  readonly pinned: StagedInstaller | undefined;
  /** No check has read the feed and trusted it for `FEED_QUIET_MS`. */
  readonly feedStale: boolean;
  /** Whether this Matter follows test builds (`<home>/test-builds.json`), as
   * the last check or Leave test builds read it, and whether the version
   * running is a test build, by its verified manifest. */
  readonly testBuilds: { readonly following: boolean; readonly runningTest: boolean };
}

/** How long Matter goes without a check that read its feed and trusted it
 * before it says so: an install that slept through a change of release keys
 * still runs, and this is how its person hears to get a new one. */
const FEED_QUIET_MS = 7 * 24 * 60 * 60_000;

/** What a check works with, and where it says how it goes. `placing` is
 * the lane a test build's move into place and Leave test builds share, so a
 * test build is never placed after Leave looked for the ones to mark. */
export interface Checking extends UpdatesConfig {
  readonly state: SubscriptionRef.SubscriptionRef<State>;
  readonly placing: Semaphore.Semaphore;
  readonly homeFiles?: HomeFiles["Service"] | undefined;
}

const UP_TO_DATE: UpdateStatus = { kind: "upToDate" };

const show = ({ state }: Checking, status: UpdateStatus) =>
  SubscriptionRef.update(state, (now) => ({ ...now, status }));

/** Placed: it runs at the next start, newer than one placed before. */
const placed = ({ state }: Checking, version: string) =>
  SubscriptionRef.update(state, (now) => ({
    ...now,
    status: UP_TO_DATE,
    ready: !now.ready || compareVersions(version, now.ready) > 0 ? version : now.ready,
  }));

/** Nothing the person can act on: what can't be trusted is as if it wasn't there. */
const refused = (checking: Checking, what: string, why: DownloadUntrusted) =>
  Effect.andThen(
    Effect.log(`${what} was refused: ${failureAccount(why)}`),
    show(checking, UP_TO_DATE),
  );

/** A step on disk that failed: the log says why, the view which step, or
 * that the disk is full. */
const stopped = (
  checking: Checking,
  version: string,
  step: string,
  failed: FileFailed,
  message: string,
) =>
  Effect.andThen(
    Effect.log(`${step} failed: ${failureAccount(failed.cause)}`),
    show(
      checking,
      diskFull(failed.cause) ? { kind: "noSpace", version } : { kind: "failed", message },
    ),
  );

/** The site couldn't be asked, or stopped answering. */
class Unreached extends Data.TaggedError("Unreached")<{ readonly cause: unknown }> {}
/** Asks the site; the request ends with the fiber that made it. */
const ask = ({ site }: UpdatesConfig, url: string, range?: string) =>
  site
    .fetch(url, { ...(range ? { headers: { range } } : {}) })
    .pipe(Effect.mapError(({ cause }) => new Unreached({ cause })));

/** The feeds a check reads: Stable's `latest.json`, which every Matter
 * reads, and the test build's `test.json`, which one that follows test builds
 * reads too. Each manifest's signed channel must be its feed's. */
const FEEDS = {
  stable: { name: "latest.json", url: latestUrl, archive: archiveName },
  test: { name: "test.json", url: testUrl, archive: testArchiveName },
} as const;

/** A feed's manifest as the site has it now, signed, for a release of this
 * platform to that feed; or the status the site answered instead. */
const latest = Effect.fn("latest")(function* (
  config: UpdatesConfig,
  channel: keyof typeof FEEDS = "stable",
) {
  const { verify, platform, site } = config;
  const feed = FEEDS[channel];
  const { response, reader } = yield* unstalled(
    answered(ask(config, feed.url(site.address, platform))),
    () => new Unreached({ cause: new Error(`its site didn't answer for ${STALL_MS / 1000} s`) }),
  );
  if (!response.ok) return response.status;
  const text = yield* boundedText({
    reader,
    limit: MANIFEST_MAX_BYTES,
    onError: (cause) => new Unreached({ cause }),
    stalled: () =>
      new Unreached({ cause: new Error(`its site sent nothing for ${STALL_MS / 1000} s`) }),
  });
  if (text === undefined)
    return yield* trusting(() => {
      throw untrusted(`${feed.name} is too large`);
    });
  const manifest = yield* verify(text);
  return yield* trusting(() => {
    // A test build is signed with the same keys: only its channel keeps it
    // off Stable's feed, and a Stable release off the test feed.
    if (manifestChannel(text) !== channel)
      throw untrusted(`its ${feed.name} isn't signed for the ${channel} channel`);
    if (manifest.platform !== platform)
      throw untrusted(`its ${feed.name} is for ${manifest.platform}, not ${platform}`);
    if (manifest.archive.url !== releaseUrl(site.address, platform, feed.archive(manifest.version)))
      throw untrusted(
        `its archive is at ${manifest.archive.url}, not where a release for ${platform} puts ${manifest.version}'s`,
      );
    return { manifest, text };
  });
}, Effect.scoped);

/** Downloads one of a release's files to `partial`, the only download:
 * true once it's whole, false when it failed, which the view says. */
const fetchFile = Effect.fn("fetchFile")(function* (
  checking: Checking,
  version: string,
  file: ReleaseFile,
  partial: string,
) {
  const folder = appFolder(checking.home);
  yield* files(() => mkdir(folder, { recursive: true, mode: 0o700 }));
  // One download at a time: another's is dropped.
  for (const entry of yield* files(() => readdir(folder)))
    if (entry.endsWith(".partial") && join(folder, entry) !== partial)
      yield* removeInApp(checking.home, join(folder, entry), "file");
  const downloading = (received: number) =>
    show(checking, { kind: "downloading", version, received, size: file.size });
  yield* downloading(0);
  const failed = yield* download({
    url: file.url,
    file: partial,
    size: file.size,
    what: `Matter ${version}`,
    clear: (path) =>
      Effect.mapError(
        removeInApp(checking.home, path, "file"),
        ({ cause }) => new UpdateDownloadFailed({ report: failureAccount(cause) }),
      ),
    get: (url, range) =>
      Effect.mapError(
        ask(checking, url, range),
        ({ cause }) =>
          new UpdateDownloadFailed({
            report: cause instanceof Error ? cause.message : "no response",
          }),
      ),
    progress: downloading,
  }).pipe(Effect.flip, Effect.option);
  if (failed._tag === "None") return true;
  yield* Effect.log(`Downloading Matter ${version} failed: ${failureAccount(failed.value)}`);
  yield* show(
    checking,
    failed.value.code === "UPDATE_NO_SPACE"
      ? { kind: "noSpace", version }
      : { kind: "failed", message: `Matter ${version} couldn't be downloaded` },
  );
  return false;
});

/** Checks a download whole, then unpacks it into `folder`, from one open
 * file: bytes that don't check reach no tar, and tar reads the bytes checked,
 * whatever happens to the file's name meanwhile. tar does its own gzip, with
 * its limits, strict (a path outside the folder, a damaged entry fails it),
 * and fails as the bytes it reads fail. Interrupted, as Matter quits, both
 * stop where they are: the bytes tar reads end. */
const unpackChecked = (archive: string, folder: string, check: ArchiveCheck) =>
  Effect.acquireUseRelease(
    files(() => open(archive, "r")),
    (handle) =>
      Effect.gen(function* () {
        yield* checked(handle.createReadStream({ start: 0, autoClose: false }), check);
        yield* trusting(() => check.finish());
        yield* Effect.tryPromise({
          try: (signal) => {
            const input = addAbortSignal(
              signal,
              handle.createReadStream({ start: 0, autoClose: false }),
            );
            return extract({ cwd: folder, strict: true, input });
          },
          catch: (cause) => new FileFailed({ cause }),
        });
      }),
    (handle) => Effect.ignore(files(() => handle.close())),
  );

/** A download whole, unpacked to a folder of its own and moved into place
 * whole. A quit ends it where it is, waiting for nothing: the folder it
 * leaves never runs, the next start removes it (`keepRecent`), and the
 * download, kept, is unpacked at the next check. Only the move into place,
 * and saying so, is one step a quit doesn't cut. */
const place = Effect.fn("place")(function* (checking: Checking, manifest: Manifest, text: string) {
  const { home, archiveCheck } = checking;
  const { version } = manifest;
  const partial = partialFile(home, version);
  const unpacking = unpackingFolder(home, version);
  yield* show(checking, { kind: "unpacking", version });
  const unpacked = yield* Effect.gen(function* () {
    if (!(yield* removeInApp(home, unpacking, "folder"))) return yield* keptForMigration(unpacking);
    yield* files(() => mkdir(join(unpacking, "code"), { recursive: true, mode: 0o700 }));
    yield* unpackChecked(partial, join(unpacking, "code"), archiveCheck(manifest));
    // Last, as the loader runs only a folder whose manifest checks.
    yield* writeNewInApp(join(unpacking, "latest.json"), text);
  }).pipe(
    Effect.andThen(
      Effect.gen(function* () {
        // A test build left while it downloaded is never placed.
        const { testBuilds } = yield* SubscriptionRef.get(checking.state);
        if (manifestChannel(text) === "test" && !testBuilds.following)
          return yield* trusting(() => {
            throw untrusted("it is a test build, and this Matter has left test builds");
          });
        if (!(yield* renameInApp(home, unpacking, versionFolder(home, version))))
          return yield* keptForMigration(unpacking);
      }).pipe(checking.placing.withPermits(1)),
    ),
    Effect.result,
  );
  if (Result.isFailure(unpacked)) {
    // tar fails (a full disk) only once every file it opened is closed;
    // nothing runnable is placed, and what can't be removed of the folder
    // now the next start removes.
    yield* Effect.ignore(removeInApp(home, unpacking, "folder"));
    const failed = unpacked.failure;
    if (failed._tag === "FileFailed")
      return yield* stopped(
        checking,
        version,
        `Unpacking Matter ${version}`,
        failed,
        `Matter ${version} couldn't be unpacked`,
      );
    yield* removeInApp(home, partial, "file");
    return yield* refused(checking, `Matter ${version}'s download`, failed);
  }
  if (!codeComplete(home, version)) {
    yield* Effect.log(`Matter ${version} isn't ready: its archive holds no code the loader runs`);
    return yield* show(checking, UP_TO_DATE);
  }
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      yield* Effect.log(
        `Matter ${version} is downloaded and checked, and runs once Matter starts again`,
      );
      yield* placed(checking, version);
      // Placed is placed: a download that can't be removed yet, as antivirus
      // holding it on Windows, goes once that version runs (`keepRecent`).
      yield* Effect.catch(removeInApp(home, partial, "file"), ({ cause }) =>
        Effect.log(`Removing Matter ${version}'s download failed: ${failureAccount(cause)}`),
      );
    }),
  );
});

/** A download whole, checked and kept as the installer Install opens. As an
 * unpack, once started it finishes, Quit waiting for it. */
const keep = Effect.fn("keep")(function* (
  checking: Checking,
  manifest: Manifest,
  name: string,
  installer: ReleaseFile,
  text: string,
) {
  const { home, state } = checking;
  const { version } = manifest;
  const partial = installerPartial(home, version);
  const kept = yield* Effect.result(
    keepInstaller({ home, version, name, partial, installer, text, manifest }),
  );
  if (Result.isFailure(kept)) {
    const failed = kept.failure;
    if (failed._tag === "FileFailed")
      return yield* stopped(
        checking,
        version,
        `Keeping Matter ${version}'s installer`,
        failed,
        `Matter ${version} couldn't be downloaded`,
      );
    yield* removeInApp(home, partial, "file");
    return yield* refused(checking, `Matter ${version}'s installer`, failed);
  }
  // The home may have moved while it downloaded: it is offered only while
  // its code opens the home as it is now.
  if (!(yield* installerOpensHome(checking, manifest))) {
    yield* Effect.log(
      `Matter ${version}'s installer isn't offered: its code doesn't open this home's format as it is`,
    );
    return yield* show(checking, UP_TO_DATE);
  }
  // Install took the one before as this was kept: that stays what it opens.
  const offered = yield* SubscriptionRef.modify(state, (now) => [
    !now.pinned,
    { ...now, status: UP_TO_DATE, ...(now.pinned ? {} : { installer: kept.success }) },
  ]);
  if (!offered) return;
  yield* Effect.log(
    `Matter ${version}'s installer is downloaded and checked, and Install opens it`,
  );
  for (const older of yield* reads(() => placedInstallers(home)))
    if (compareVersions(older, version) < 0)
      yield* Effect.catch(removeInApp(home, installerFolder(home, older), "folder"), ({ cause }) =>
        Effect.log(`Removing Matter ${older}'s installer failed: ${failureAccount(cause)}`),
      );
}, Effect.uninterruptible);

/** A version built for another Electron: its platform's installer, when
 * this install takes one, downloaded, checked and kept with its manifest. */
const fetchInstaller = Effect.fn("fetchInstaller")(function* (
  checking: Checking,
  manifest: Manifest,
  text: string,
) {
  const { version } = manifest;
  const { home, platform, site, state } = checking;
  // The one Install took, or one as new, stays: the greatest is kept.
  const { pinned, installer: staged } = yield* SubscriptionRef.get(state);
  if (pinned || (staged && compareVersions(staged.version, version) >= 0))
    return yield* show(checking, UP_TO_DATE);
  const name = installerName(version, platform);
  const installer = installerOf(text);
  // Linux takes no installer, a release may name none, and one larger than
  // Matter downloads is the download page's.
  if (!name || !installer || installer.size > DOWNLOAD_MAX_BYTES)
    return yield* show(checking, { kind: "freshDownload", version });
  if (installer.url !== releaseUrl(site.address, platform, name)) {
    yield* Effect.log(
      `Matter's update was refused: its installer is at ${installer.url}, not where a release for ${platform} puts ${version}'s`,
    );
    return yield* show(checking, UP_TO_DATE);
  }
  if (yield* fetchFile(checking, version, installer, installerPartial(home, version)))
    yield* keep(checking, manifest, name, installer, text);
});

/** A check read the feed and trusted it: the week counts from now. */
const feedTrusted = (checking: Checking) =>
  Effect.gen(function* () {
    yield* SubscriptionRef.update(checking.state, (now) => ({ ...now, feedStale: false }));
    yield* writeFeedSince(checking.home, yield* Clock.currentTimeMillis, checking.homeFiles);
  }).pipe(
    Effect.catch((failure) =>
      Effect.log(`Matter couldn't note its good update check: ${failureAccount(failure)}`),
    ),
  );

/** A check couldn't read the feed or trust it: once that has lasted a week
 * since the last that could, the view says so. A home that never had one
 * counts from its first check. One whose record can't be read says so at
 * once: Matter can't tell, and staying quiet could leave an install that
 * can no longer update never saying it. */
const feedLost = (checking: Checking) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const since = yield* readFeedSince(checking.home);
    if (since === undefined) yield* writeFeedSince(checking.home, now, checking.homeFiles);
    return now - (since ?? now) >= FEED_QUIET_MS;
  }).pipe(
    Effect.catch((failure) =>
      Effect.as(
        Effect.log(`Matter couldn't read when it last checked well: ${failureAccount(failure)}`),
        failure._tag === "HOME_FILE_UNREADABLE",
      ),
    ),
    Effect.flatMap((feedStale) =>
      SubscriptionRef.update(checking.state, (state) => ({ ...state, feedStale })),
    ),
  );

/** Of Stable's manifest and, while this Matter follows test builds, the test
 * build's, the newer usable one; Stable's when they are the same version or
 * when the test build is already marked bad, and Stable's status when neither
 * feed answered with a usable manifest. A missing test feed (404) is quiet,
 * and one that can't be reached or trusted is logged and passed over, so
 * Stable's update still comes. */
const withTest = (checking: Checking, stable: number | { manifest: Manifest; text: string }) =>
  Effect.gen(function* () {
    // In Leave's lane, so a read from before Leave never turns following
    // back on after it.
    const following = yield* readTestBuilds(checking.home).pipe(
      Effect.tap((following) =>
        SubscriptionRef.update(checking.state, (now) => ({
          ...now,
          testBuilds: { ...now.testBuilds, following },
        })),
      ),
      checking.placing.withPermits(1),
    );
    if (!following) return stable;
    const test = yield* latest(checking, "test").pipe(
      Effect.catch((failure) => {
        if (failure._tag === "DESK_UNAVAILABLE" || failure._tag === "CLIENT_GONE")
          return Effect.fail(failure);
        const why = failure._tag === "Unreached" ? failure.cause : failure;
        return Effect.as(
          Effect.log(`Matter's test build was passed over: ${failureAccount(why)}`),
          undefined,
        );
      }),
    );
    if (typeof test === "number") {
      if (test !== 404)
        yield* Effect.log(`Matter's site answered its test build check with ${test}`);
      return stable;
    }
    if (!test) return stable;
    // A test build already marked bad never hides a newer Stable release.
    const testStart = readStart(checking.home, test.manifest.version);
    if (testStart !== undefined && testStart !== "unreadable" && testStart.state === "bad")
      return stable;
    if (typeof stable === "number") return test;
    return compareVersions(test.manifest.version, stable.manifest.version) > 0 ? test : stable;
  });

/** What the site has now, or undefined once the view says why there is
 * none. With no desk to ask the loader, the check ends where it is and says
 * nothing: no desk, no person to tell. */
const found = (checking: Checking) =>
  latest(checking).pipe(
    Effect.flatMap((answer) => withTest(checking, answer)),
    // A signed manifest older than what runs is no sign the feed is current:
    // a site serving an old one would keep the week's notice quiet. A Matter
    // that follows test builds runs ahead of Stable, so Stable's signed
    // manifest is its sign, with or without a test build out.
    Effect.tap((answer) =>
      Effect.flatMap(SubscriptionRef.get(checking.state), ({ testBuilds }) =>
        typeof answer !== "number" &&
        (testBuilds.following ||
          compareVersions(answer.manifest.version, checking.loader.version) >= 0)
          ? feedTrusted(checking)
          : feedLost(checking),
      ),
    ),
    Effect.catch((none) => {
      if (none._tag === "DESK_UNAVAILABLE" || none._tag === "CLIENT_GONE") return Effect.void;
      if (none._tag === "UPDATE_UNTRUSTED")
        return Effect.andThen(feedLost(checking), refused(checking, "Matter's update", none));
      const { cause } = none;
      return Effect.andThen(
        feedLost(checking),
        Effect.andThen(
          Effect.log(`Matter's update check couldn't reach its site: ${failureAccount(cause)}`),
          show(checking, { kind: "failed", message: "Matter couldn't reach its site" }),
        ),
      );
    }),
  );

const checkOnce = Effect.fn("checkOnce")(function* (checking: Checking) {
  const { home, loader } = checking;
  const answer = yield* found(checking);
  if (answer === undefined) return;
  if (typeof answer === "number") {
    yield* Effect.log(`Matter's site answered its update check with ${answer}`);
    return yield* show(checking, {
      kind: "failed",
      message: "Matter's site didn't answer its update check",
    });
  }
  const { manifest, text } = answer;
  const { version } = manifest;
  if (compareVersions(version, loader.version) <= 0) return yield* show(checking, UP_TO_DATE);
  // Older than a version ready or an installer kept: a site serving an old
  // release again, which is never fetched over the newer.
  const { ready, installer, pinned } = yield* SubscriptionRef.get(checking.state);
  const have = [ready, installer?.version, pinned?.version].filter((each) => each !== undefined);
  if (have.some((each) => compareVersions(version, each) < 0))
    return yield* show(checking, UP_TO_DATE);
  const start = readStart(home, version);
  if (start !== undefined && start !== "unreadable" && start.state === "bad")
    return yield* show(checking, UP_TO_DATE);
  switch (yield* unfitHere(checking, manifest)) {
    case undefined:
      break;
    // Its installer would bring a new loader or Electron.
    case "electron":
    case "loader":
      return yield* fetchInstaller(checking, manifest, text);
    // No app of it would open this home: nothing is fetched or offered, and
    // a home older than it opens is told the way on.
    case "homeOlder":
      yield* Effect.log(
        `Matter ${version} isn't downloaded: it doesn't open this home's format, which is older than it opens`,
      );
      return yield* show(checking, { kind: "outOfReach", version });
    default:
      yield* Effect.log(
        `Matter ${version} isn't downloaded: it doesn't open this home's format, or that can't be read`,
      );
      return yield* show(checking, UP_TO_DATE);
  }
  // Code larger than Matter downloads comes as its installer.
  if (manifest.archive.size > DOWNLOAD_MAX_BYTES)
    return yield* fetchInstaller(checking, manifest, text);
  if (existsSync(versionFolder(home, version))) {
    if (codeComplete(home, version)) return yield* placed(checking, version);
    // Never offered: the loader would skip it.
    yield* Effect.log(`Matter ${version} isn't ready: its code isn't all there`);
    return yield* show(checking, UP_TO_DATE);
  }
  if (yield* fetchFile(checking, version, manifest.archive, partialFile(home, version)))
    yield* place(checking, manifest, text);
});

const CHECK_FAILED: UpdateStatus = { kind: "failed", message: "Matter couldn't check for updates" };
const CHECKING: UpdateStatus = { kind: "checking" };

/** One check, and the download it finds. It never fails: how it went is the
 * view's, and why it failed Matter's log's. It says it checks from its
 * start, so no answer of the last one stands while it runs; one that ends
 * having said nothing new (no desk to ask, or interrupted: Quit is no
 * failure) leaves the view where it was before it, the download too. */
export const check = (checking: Checking): Effect.Effect<void> =>
  Effect.flatMap(SubscriptionRef.get(checking.state), ({ status: before }) =>
    Effect.andThen(show(checking, CHECKING), checkWork(checking)).pipe(
      Effect.ensuring(
        SubscriptionRef.update(checking.state, (now) =>
          now.status.kind === "checking" ? { ...now, status: before } : now,
        ),
      ),
    ),
  );

/** One check's work, its failures said in the view. */
const checkWork = (checking: Checking): Effect.Effect<void> =>
  checkOnce(checking).pipe(
    Effect.catch(({ cause }: FileFailed) =>
      Effect.andThen(
        Effect.log(`Matter's update check failed: ${failureAccount(cause)}`),
        show(checking, CHECK_FAILED),
      ),
    ),
    // A bug stays one, and the view doesn't stay on a check that has ended.
    Effect.tapDefect((defect) =>
      Effect.andThen(
        Effect.logError(`Matter's update check failed: ${failureAccount(defect)}`),
        show(checking, CHECK_FAILED),
      ),
    ),
  );
