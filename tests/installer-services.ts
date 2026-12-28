import { cp, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { onTestFinished } from "vitest";
import { Connection } from "../src/door/connection.ts";
import type { Home } from "../src/home/home.ts";
import type { HomeFiles } from "../src/home/home-files.ts";
import { Permissions } from "../src/home/permissions.ts";
import { type InstalledQuark, InstalledQuarks } from "../src/home/registry.ts";
import { buildQuark } from "../src/installer/build.ts";
import { sourceDigest } from "../src/installer/changed-quarks.ts";
import {
  type BuildOrigin,
  type InstallFailure,
  QuarkInstallCancelledError,
} from "../src/installer/failures.ts";
import { InstallerHost } from "../src/installer/host.ts";
import { Installer } from "../src/installer/installer.ts";
import { Marketplaces } from "../src/installer/marketplaces.ts";
import { Repositories } from "../src/installer/repositories.ts";
import type { Site } from "../src/installer/site-transport.ts";
import { InstallProgress, statusView, updateIn } from "../src/installer/status.ts";
import { makeWorkshop } from "../src/installer/workshop.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { Poller } from "../src/sdk/backend/services.ts";
import { TEST_BUILDS_VARIABLE } from "../src/sdk/build/test-target.ts";
import type { QuarkManifest } from "../src/sdk/contracts.ts";
import { SiteUnreached } from "../src/updates/site.ts";
import { loadInstalledQuarks, onHome, runOnHome } from "./home.ts";
import { buildEnvironment } from "./host-fixture.ts";
import { TEST_KEYS } from "./official-listing.ts";
import { testSides } from "./test-connection.ts";

/** Matter's site out of reach: a test that reads it gives a site of its own. */
const unreached: Site = {
  address: "",
  fetch: () => Effect.fail(new SiteUnreached({ cause: new Error("No site in this test") })),
};

/** A test ends what it starts: no process is recorded. */
const unrecorded = () => () => {};

/** The installer's services as main builds them: the installed quarks and
 * Matter's repositories, its own marketplace reached through `site`, each
 * process they start recorded by `track`. */
export const installerLayer = (
  site: Site = unreached,
  track: (pid: number) => () => void = unrecorded,
  keys: ReadonlyMap<string, string> = TEST_KEYS,
) =>
  Repositories.layer(site, keys).pipe(
    Layer.provideMerge(
      Layer.mergeAll(InstalledQuarks.layer, Layer.succeed(ProcessLedger, ledgerOf(track))),
    ),
  );

/** Runs Effects on the installer's services over `home`, as main's `run` does. */
export const runInstaller = (home: string, site: Site = unreached) =>
  runOnHome(home, installerLayer(site));

/** Where a test reads what Matter's log would say. */
const loggedTo = (lines: string[]) =>
  Logger.layer([
    Logger.make(({ message }) => {
      lines.push((Array.isArray(message) ? message : [message]).map(String).join(" "));
    }),
  ]);

/** A poller that never checks on its own: a test asks. */
const askedOnly = Layer.succeed(
  Poller,
  Poller.of({ every: (_gap, check) => Effect.succeed(Effect.scoped(check)) }),
);

type Runs<R> = <A, E>(effect: Effect.Effect<A, E, R>) => Promise<A>;

const marketplacesOf = (run: Runs<Marketplaces | Repositories>) => {
  const ask = <A, E>(use: (marketplaces: Marketplaces["Service"]) => Effect.Effect<A, E>) =>
    run(Marketplaces.use(use));
  return {
    run,
    service: () => run(Marketplaces),
    snapshot: () => ask((marketplaces) => marketplaces.snapshot),
    read: (options?: { url?: string; again?: boolean }) =>
      ask((marketplaces) => marketplaces.read(options)),
    page: (url: string, folder: string | undefined) =>
      ask((marketplaces) => marketplaces.page(url, folder)),
    add: (raw: unknown) => ask((marketplaces) => marketplaces.add(raw)),
    remove: (url: string, shown?: { ref: string | undefined }) =>
      ask((marketplaces) => marketplaces.remove(url, shown)),
    repositories: <A, E>(use: (repositories: Repositories["Service"]) => Effect.Effect<A, E>) =>
      run(Repositories.use(use)),
  };
};

/** The marketplaces over `home`, the one named `official` in place of
 * Matter's own, with the installer's services they share Matter's copies
 * with. What they log goes to `logged`. */
export function marketplacesOn(
  home: string,
  official: { url: string; ref?: string },
  {
    site = unreached,
    logged = [],
    track,
    keys,
  }: {
    site?: Site;
    logged?: string[];
    track?: (pid: number) => () => void;
    /** The official listing's keys, the tests' own unless given. */
    keys?: ReadonlyMap<string, string>;
  } = {},
) {
  return marketplacesOf(
    runOnHome(
      home,
      Marketplaces.layerTest(official).pipe(
        Layer.provideMerge(installerLayer(site, track, keys)),
        Layer.provideMerge(loggedTo(logged)),
      ),
    ),
  );
}

interface InstallerOptions {
  home: string;
  /** Matter's kit, prepared, or what each build waits on for it. */
  packages: string | Promise<string> | (() => Promise<string>);
  node?: string;
  track?: (pid: number) => () => void;
  /** The installed quarks as the host loads them, when the test marks them. */
  installed?: () => Promise<readonly InstalledQuark[]>;
  /** Stores a built package as one change, as main's Quarks changes do. */
  commit?<T>(write: () => Promise<T>): Promise<T>;
  /** Run in the build's own fiber as its store begins, as a late cancel or
   * Matter's quit lands there. */
  storing?: Effect.Effect<void>;
  /** Told at each change of what the installer shows. */
  changed?(): void;
  site?: Site;
  /** The official listing's keys, the tests' own unless given. */
  keys?: ReadonlyMap<string, string>;
  /** The marketplace in place of Matter's own, when the test reads marketplaces beside. */
  official?: { url: string; ref?: string };
  logged?: string[];
  /** The installed quarks, Matter's repositories and the ledger, when the
   * test stands in for one of them (`installerLayer` otherwise). */
  base?: Layer.Layer<InstalledQuarks | Repositories | ProcessLedger, never, Home | HomeFiles>;
  /** Builds through `keptBuild`: for a test of what the installer decides,
   * whose assertions read nothing the build made. */
  keptBuilds?: true;
}

/** Packages this test process built for tests of what the installer decides:
 * by the source's files (`sourceDigest`), the quark.json reviewed and the
 * providers' contract folders. The same input is built once, for real, and
 * the package kept in the run's builds folder; a failed build is never kept. */
const keptBuilds = new Map<string, string>();
const keptBuild: InstallerHost["Service"]["build"] = (environment, folder, options) =>
  Effect.gen(function* () {
    const digest = yield* Effect.option(sourceDigest(folder));
    if (Option.isNone(digest)) return yield* buildQuark(environment, folder, options);
    const contracts = yield* environment.contracts((each) =>
      Effect.succeed(each.map(({ name, directory }) => `${name}=${directory}`)),
    );
    const key = [digest.value, options.reviewed ?? "", ...contracts].join("\0");
    const known = keptBuilds.get(key);
    if (known !== undefined) {
      yield* options.moved("building");
      return known;
    }
    const built = yield* buildQuark(environment, folder, options);
    const builds = process.env[TEST_BUILDS_VARIABLE];
    if (!builds) return yield* Effect.die(new Error(`${TEST_BUILDS_VARIABLE} isn't set`));
    const into = join(yield* Effect.promise(() => mkdtemp(join(builds, "installer-"))), "package");
    yield* Effect.promise(() => cp(built, into, { recursive: true, verbatimSymlinks: true }));
    keptBuilds.set(key, into);
    return built;
  });

type Services =
  | Installer
  | InstallProgress
  | InstalledQuarks
  | Repositories
  | Permissions
  | Marketplaces;

/**
 * The installer over `home`, as main builds it, with the promise surface a
 * test asks it through, as main's promise owners do through `run`: what an
 * install prepares lives in a scope of its own until it is discarded, and
 * what the windows read of it is read in the same turn (once its layer is
 * built, which its first call does).
 */
export function installerOn(options: InstallerOptions) {
  const { home, site = unreached } = options;
  const { installed, commit } = options;
  const { packages } = options;
  const host = InstallerHost.layerTest({
    packages:
      typeof packages === "string"
        ? packages
        : Effect.promise(() => (typeof packages === "function" ? packages() : packages)),
    ...(options.node ? { node: options.node } : {}),
    ...(options.keptBuilds ? { build: keptBuild } : {}),
    ...(installed ? { installed: Effect.promise(installed) } : {}),
    ...(commit
      ? {
          commit: <E>(store: Effect.Effect<QuarkManifest, E>) =>
            Effect.map(
              Effect.flatten(
                Effect.promise(() => commit(() => runtime.runPromise(Effect.exit(store)))),
              ),
              (manifest) => ({ manifest }),
            ),
        }
      : options.storing
        ? {
            commit: <E>(store: Effect.Effect<QuarkManifest, E>) =>
              Effect.map(Effect.andThen(options.storing ?? Effect.void, store), (manifest) => ({
                manifest,
              })),
          }
        : {}),
  });
  const base = options.base ?? installerLayer(site, options.track, options.keys);
  const layer = Layer.mergeAll(
    Installer.layer.pipe(
      Layer.provideMerge(InstallProgress.layer),
      Layer.provide(Layer.mergeAll(host, askedOnly, Permissions.layer)),
    ),
    Permissions.layer,
    Marketplaces.layerTest(options.official ?? { url: "about:none" }),
  ).pipe(Layer.provideMerge(base), Layer.provideMerge(loggedTo(options.logged ?? [])));
  const runtime = ManagedRuntime.make(onHome(home, layer));
  onTestFinished(() => runtime.dispose());
  const run = <A, E>(
    effect: Effect.Effect<A, E, Services>,
    options?: { readonly signal?: AbortSignal | undefined },
  ) => runtime.runPromise(effect, options?.signal ? { signal: options.signal } : {});
  const ask = <A, E>(
    use: (installer: Installer["Service"]) => Effect.Effect<A, E>,
    signal?: AbortSignal,
  ) => run(Installer.use(use), { signal });
  const status = () =>
    runtime.runSync(InstallProgress.use((progress) => SubscriptionRef.get(progress.status)));
  const { changed } = options;
  if (changed)
    // Followed until Matter's end, which ends it.
    void run(
      InstallProgress.use((progress) =>
        Stream.runForEach(Stream.changes(SubscriptionRef.changes(progress.status)), () =>
          Effect.sync(changed),
        ),
      ),
    ).catch(() => {});
  /** What a step prepared, in a scope of its own until `discard`. */
  const held = async <A extends { install: Effect.Effect<QuarkManifest, InstallFailure> }, E>(
    prepare: (installer: Installer["Service"]) => Effect.Effect<A, E, Scope.Scope>,
    signal?: AbortSignal,
  ) => {
    const scope = Scope.makeUnsafe();
    const discard = () => Effect.runPromise(Scope.close(scope, Exit.void));
    onTestFinished(discard);
    try {
      const prepared = await ask((installer) => Scope.provide(prepare(installer), scope), signal);
      return {
        ...prepared,
        // Its call cancelled, as an agent's task is: nothing was installed.
        install: (cancel?: AbortSignal) =>
          run(prepared.install, { signal: cancel }).catch((error: unknown) => {
            throw cancel?.aborted ? new QuarkInstallCancelledError() : error;
          }),
        discard,
      };
    } catch (error) {
      await discard();
      throw error;
    }
  };
  /** A connection the test's windows open reviews as, until `end`. */
  const connected = () => {
    const scope = Scope.makeUnsafe();
    const connection = Effect.runSync(
      Connection.make({ device: "a-device" }, testSides().sides).pipe(Scope.provide(scope)),
    );
    const as = <A, E>(effect: Effect.Effect<A, E, Connection>) =>
      Effect.provideService(effect, Connection, connection);
    return {
      prepare: (raw: unknown) => ask((installer) => as(installer.prepare(raw))),
      prepareUpdate: (quarkId: string) => ask((installer) => as(installer.prepareUpdate(quarkId))),
      end: () => Effect.runPromise(Scope.close(scope, Exit.void)),
    };
  };
  // Matter's window, which lasts the test.
  const window = connected();
  const prepareFolder = (
    path: string,
    asked: { by: "person" | "agent"; replace?: boolean; upstream?: string },
  ) => held((installer) => installer.prepareFolder(path, asked));
  return {
    run,
    service: () => run(Installer),
    /** The service, once the layer is built (after the first call). */
    serviceNow: () => runtime.runSync(Installer),
    marketplaces: marketplacesOf(run),
    prepare: window.prepare,
    prepareUpdate: window.prepareUpdate,
    /** Another connection, which opens reviews of its own. */
    connect: connected,
    accept: (reviewId: string) => ask((installer) => installer.accept(reviewId)),
    acceptUpdates: async (reviewIds: readonly string[]) =>
      (await ask((installer) => installer.acceptUpdates(reviewIds))).map((install) => run(install)),
    close: (reviewId: string) => ask((installer) => installer.close(reviewId)),
    /** Matter's window goes: the reviews it opened close with it. */
    leave: window.end,
    prepareInstall: (
      raw: unknown,
      { replace, signal }: { replace?: boolean; signal?: AbortSignal } = {},
    ) =>
      held(
        (installer) => installer.prepareInstall(raw, replace === undefined ? {} : { replace }),
        signal,
      ),
    prepareFolder,
    // Read and installed as one ask, as Settings' folder install is.
    installFolder: (
      path: string,
      { by, signal }: { by: "person" | "agent"; signal?: AbortSignal },
    ) =>
      ask(
        (installer) =>
          Effect.scoped(
            Effect.flatMap(installer.prepareFolder(path, { by }), (prepared) => prepared.install),
          ),
        signal,
      ).catch((error: unknown) => {
        throw signal?.aborted ? new QuarkInstallCancelledError() : error;
      }),
    refresh: ({ fresh }: { fresh?: number } = {}) =>
      ask((installer) => (fresh === undefined ? installer.check : installer.checkFresh(fresh))),
    rebuild: (quark: InstalledQuark) => ask((installer) => installer.rebuild(quark)),
    cancel: (id: string) => ask((installer) => installer.cancel(id)),
    writeSource: (quarkId: string, into: string) =>
      ask((installer) => installer.writeSource(quarkId, into)),
    writeUpstream: (quarkId: string) => ask((installer) => installer.writeUpstream(quarkId)),
    updateFor: (quarkId: string) => updateIn(status(), quarkId),
    get progress() {
      return statusView(status()).building;
    },
    get failed() {
      return statusView(status()).failed;
    },
    status,
    /** Matter quitting: everything it holds goes. */
    stop: () => runtime.dispose(),
  };
}

/** The installer over `home` alone, building with this checkout's packages. */
export const installerIn = (home: string) =>
  installerOn({ home, ...buildEnvironment, installed: () => loadInstalledQuarks(home) });

export type TestInstaller = ReturnType<typeof installerOn>;

/** Builds `folder` as an install does, its package discarded once built:
 * what a test reads is whether, and how, it failed. */
export const built = (
  environment: { packages: string; node: string; track?: (pid: number) => () => void },
  folder: string,
  options: { origin?: BuildOrigin; reviewed?: string } = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.asVoid(
        buildQuark(
          { packages: environment.packages, node: environment.node, contracts: (use) => use([]) },
          folder,
          { moved: () => Effect.void, ...options },
        ),
      ),
    ).pipe(Effect.provideService(ProcessLedger, ledgerOf(environment.track ?? unrecorded))),
  );

/** The workshop as main keeps it: each failure said as main says it, and
 * never thrown. */
export function keepWorkshop(
  home: string,
  sources: { matter: string; node: string; packages: string },
  failed: (error: unknown) => void,
) {
  const workshop = Effect.runSync(
    makeWorkshop(home, { ...sources, packages: Effect.succeed(sources.packages) }),
  );
  const said = (error: unknown) => Effect.sync(() => failed(error));
  return {
    start: (quarks: readonly InstalledQuark[], signal?: AbortSignal) =>
      Effect.runPromise(
        workshop.start(quarks).pipe(
          Effect.flatMap(({ unplaced }) => (unplaced ? said(unplaced) : Effect.void)),
          Effect.catch(said),
        ),
        signal ? { signal } : {},
      ),
    changed: (quarks: readonly InstalledQuark[]) =>
      Effect.runPromise(workshop.changed(quarks).pipe(Effect.catch(said))),
  };
}
