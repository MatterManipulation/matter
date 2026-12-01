import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type InstalledQuark, InstalledQuarks } from "../home/registry.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import { buildQuark } from "./build.ts";
import type { KitUnavailable, QuarkStartFailed } from "./failures.ts";

/** What storing a built package produced: the manifest stored, and when the
 * installed revision applied to the host and failed to start, why. */
export interface StoredPackage {
  readonly manifest: QuarkManifest;
  readonly startFailure?: QuarkStartFailed;
}

/**
 * What the installer needs of main's owners, as a port of its own tier: the
 * installed quarks as the host runs them (marked for building again,
 * `Rebuilds`), the one change of the running set a stored package takes
 * (`QuarkChanges`), and the kit (`Kit`). The installer names none of main's
 * services; main provides this (`installer-layers.ts`).
 */
export class InstallerHost extends Context.Service<
  InstallerHost,
  {
    /** The installed quarks, on or off, as the host would load them. */
    readonly installed: Effect.Effect<readonly InstalledQuark[]>;
    /** Runs `store`, which stores a built package in the registry, as one
     * change to the quarks Matter runs. It runs whole once begun. */
    readonly commit: <E>(store: Effect.Effect<QuarkManifest, E>) => Effect.Effect<StoredPackage, E>;
    /** Matter's selected kit, prepared once; an unavailable kit fails builds alone. */
    readonly packages: Effect.Effect<string, KitUnavailable>;
    /** A Node runtime to build with: Electron's own binary, run as Node, or node. */
    readonly node: string;
    /** Builds a quark's source into its package: `buildQuark`, which a test
     * about the installer's decisions may answer from a build it kept. */
    readonly build: typeof buildQuark;
  }
>()("@matter/InstallerHost") {
  /** As a test runs the installer: the registry's quarks, each store on its
   * own, the kit at `packages`, unless the test says otherwise. */
  static readonly layerTest = (
    given: Partial<Omit<InstallerHost["Service"], "packages">> & {
      packages: string | Effect.Effect<string, KitUnavailable>;
    },
  ) =>
    Layer.effect(
      InstallerHost,
      Effect.map(InstalledQuarks, (quarks) =>
        InstallerHost.of({
          installed: quarks.load.pipe(Effect.orDie),
          commit: (store) => Effect.map(store, (manifest) => ({ manifest })),
          node: process.execPath,
          build: buildQuark,
          ...given,
          packages:
            typeof given.packages === "string" ? Effect.succeed(given.packages) : given.packages,
        }),
      ),
    );
}
