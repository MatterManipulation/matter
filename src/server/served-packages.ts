import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { InstalledQuark } from "../home/registry.ts";

/** Where a package's files are, and the one file it serves when only its icon may. */
export interface Served {
  readonly directory: string;
  readonly only?: string;
}

/**
 * Every package this run has served, by quark and revision: the window's
 * URLs name a revision, so a renderer still loaded during a replacement gets
 * its own package's files, never the next one's. A quark that is off serves
 * its files too, its icon for one, though nothing loads its UI; one that
 * waits to be built again for this Matter, or failed to be, serves its icon
 * alone (`only`), which nothing runs.
 */
export class ServedPackages extends Context.Service<
  ServedPackages,
  {
    /** A set the host is about to run, before it does: the window may ask
     * for its packages' files before the host answers. */
    readonly remember: (quarks: readonly InstalledQuark[]) => Effect.Effect<void>;
    readonly served: (id: string, revision: string) => Effect.Effect<Served | undefined>;
  }
>()("@matter/ServedPackages") {
  static readonly layer = Layer.effect(
    ServedPackages,
    Effect.gen(function* () {
      const served = yield* Ref.make<ReadonlyMap<string, Served>>(new Map());
      return ServedPackages.of({
        remember: (quarks) =>
          Ref.update(served, (now) => {
            const next = new Map(now);
            for (const quark of quarks) {
              const key = `${quark.manifest.id}@${quark.revision}`;
              if (!quark.error) next.set(key, { directory: quark.directory });
              else if (quark.rebuild && quark.manifest.icon && !next.has(key))
                next.set(key, { directory: quark.directory, only: quark.manifest.icon });
            }
            return next;
          }),
        served: (id, revision) =>
          Effect.map(Ref.get(served), (now) => now.get(`${id}@${revision}`)),
      });
    }),
  );
}
