import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { onTestFinished } from "vitest";
import type { CallTarget, QuarkIdentity } from "../src/contract/quark-identity.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import {
  InstalledQuarks,
  type InstallOptions,
  type QuarkSource,
  readManifest,
} from "../src/home/registry.ts";

/** `layer`'s services over the folder at `home`, taken as it is: no home is
 * claimed, and each file is read as the layer is built. */
export const onHome = <A, E>(
  home: string,
  layer: Layer.Layer<A, E, Home | HomeFiles>,
): Layer.Layer<A, E> =>
  layer.pipe(Layer.provide(HomeFiles.layer), Layer.provide(Home.layerTest(home)));

/** The home's files over the folder at `home`, as the agent process has them. */
export const homeFilesOn = (home: string) =>
  HomeFiles.layer.pipe(Layer.provide(Home.layerTest(home)));
/** The home's files, for a test of the formats that name their files whole
 * (a conversation's, an agent's): their lanes, for the test's whole effect. */
export const wholeFiles = homeFilesOn(join(tmpdir(), "matter-tests-files-named-whole"));
/** One of the home's Effects over `home`, its files' lanes its own. */
export const atHome = <A, E>(home: string, effect: Effect.Effect<A, E, HomeFiles>) =>
  effect.pipe(Effect.provide(homeFilesOn(home)));
/** Runs one of the home's Effects over `home`, for a test that is promise code. */
export const inHome = <A, E>(home: string, effect: Effect.Effect<A, E, HomeFiles>) =>
  Effect.runPromise(effect.pipe(Effect.provide(homeFilesOn(home))));

/** Runs Effects on `layer`'s services over `home`, for a test or an owner
 * that is still promise code, as main's `run` does: one set of services,
 * closed when the test ends. It rejects with the failure itself. */
export function runOnHome<A, E>(home: string, layer: Layer.Layer<A, E, Home | HomeFiles>) {
  const runtime = ManagedRuntime.make(onHome(home, layer));
  onTestFinished(() => runtime.dispose());
  return <X, XE>(effect: Effect.Effect<X, XE, A>, options?: { readonly signal?: AbortSignal }) =>
    runtime.runPromise(effect, options);
}

// A test's set-up of installed quarks, each call on the home's files as they
// are: the registry reads the disk every time.
const quarks = <X, XE>(
  home: string,
  use: (quarks: InstalledQuarks["Service"]) => Effect.Effect<X, XE>,
) =>
  Effect.runPromise(
    InstalledQuarks.use(use).pipe(Effect.provide(onHome(home, InstalledQuarks.layer))),
  );
/** What a test's install is asked over: whatever holds the package's ID now. */
const heldNow = (installed: InstalledQuarks["Service"], directory: string) =>
  Effect.gen(function* () {
    const { id } = yield* readManifest(directory).pipe(
      Effect.catch(({ cause }) => Effect.die(cause)),
    );
    const held = (yield* installed.load).find((quark) => quark.manifest.id === id);
    return { id, over: held ? { installation: held.installation } : null };
  });
/** Installs a package as a test sets a home up: over whatever holds its ID
 * now, unless the test names what it was asked over (`target`). */
export const installOver = <E = never>(
  installed: InstalledQuarks["Service"],
  directory: string,
  options: Partial<InstallOptions<E>> = {},
) =>
  Effect.gen(function* () {
    const target = options.target ?? (yield* heldNow(installed, directory));
    return yield* installed.install(directory, { ...options, target });
  });
export const installQuark = (
  home: string,
  directory: string,
  options: Partial<InstallOptions> = {},
) => quarks(home, (installed) => installOver(installed, directory, options));
export const loadInstalledQuarks = (home: string) => quarks(home, (installed) => installed.load);
export const removeQuark = (home: string, identity: QuarkIdentity, source?: QuarkSource) =>
  quarks(home, (installed) => installed.remove(identity, source));
export const setQuarkEnabled = (home: string, target: CallTarget, enabled: boolean) =>
  quarks(home, (installed) => installed.setEnabled(target, enabled));
